import type { Page, Route } from "@playwright/test";
import { createAdaptiveHotelSetupStatusMock } from "./sharedHotelSetupMocks";
import { mockBookingModules } from "./featureHubModuleMocks";
import { mockSetupChecklistUnavailable } from "./setupChecklistMocks";
import { mockHotelAccountAgreements } from "./hotelAccountAgreementsMocks";
import { mockGoogleMaps } from "./googleMapsFake";
import { checkinSettingsResponse } from "./checkinSettingsMocks";
import { fulfillCorsPreflight } from "./cors";

export const PMS_WEB_PROPERTY_ID = "f6853000-0000-4000-8000-000000000001";
export const PMS_WEB_ROOM_TYPE_ID = "room_type_alpine_suite";
export const PMS_WEB_ROOM_ID = "room_101";
export const PMS_WEB_RESERVATION_ID = "guest_booking_ada";
export const PMS_WEB_INBOX_THREAD_ID = "thread_ada";

/** VAY-2606: the read-only Channel manager page, for a hotel without a Channex connection. */
export const pmsWebChannelManagerView = {
  contractVersion: "pms-channel-manager-view.v1",
  propertyId: PMS_WEB_PROPERTY_ID,
  connection: { status: "disconnected" },
  channels: { status: "unavailable" },
  rooms: [],
  sync: {
    prices: { status: "never", lastSuccessAt: null, retryAt: null },
    bookings: { status: "never", lastCheckedAt: null, latest: null },
  },
  problems: [],
};

export const pmsWebChannexSnapshot = {
  contractVersion: "pms-channex-management.v1",
  propertyId: PMS_WEB_PROPERTY_ID,
  connection: {
    status: "disconnected",
    externalPropertyId: null,
    messagingAppInstalled: false,
  },
  mappings: { roomTypes: [], ratePlans: [] },
  channels: [],
  markups: [],
  sync: Object.fromEntries(
    ["booking", "ari", "message", "mapping"].map((domain) => [
      domain,
      {
        status: "idle",
        lastAttemptAt: null,
        lastSuccessAt: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        retryAfter: null,
      },
    ]),
  ),
  capabilityModes: {
    connection: "observe_only",
    provisioning: "observe_only",
    ariSync: "observe_only",
    bookingSync: "observe_only",
    markups: "observe_only",
    messaging: "observe_only",
    iframe: "observe_only",
  },
  activeOperation: null,
};

const propertySummary = {
  id: PMS_WEB_PROPERTY_ID,
  name: PMS_WEB_PROPERTY_ID,
  slug: PMS_WEB_PROPERTY_ID,
  location: "",
  country: "",
};

const propertyProfile = {
  ...propertySummary,
  timezone: "Europe/Vienna",
  instant_book: true,
  instantBook: true,
  same_day_bookings_enabled: true,
  sameDayBookingsEnabled: true,
  same_day_booking_cutoff_time: "18:00",
  sameDayBookingCutoffTime: "18:00",
};

export const sharedPropertyProfile = {
  propertyId: PMS_WEB_PROPERTY_ID,
  profileRevision: 1,
  profile: {
    displayName: "Alpenrose Munich",
    propertyType: "hotel",
    location: {
      countryCode: "DE",
      city: "Munich",
      streetAddress: "Alpenstrasse 12",
      postalCode: "80331",
      timezone: "Europe/Berlin",
      latitude: 48.1372,
      longitude: 11.5756,
      localityPublic: true,
      geoPublic: true,
      mapDisplayMode: "exact",
    },
    contacts: [
      {
        channelType: "website",
        value: "https://alpenrose.example",
        purpose: "general",
        isPublic: true,
      },
      {
        channelType: "email",
        value: "reservations@alpenrose.example",
        purpose: "guest",
        isPublic: false,
      },
      {
        channelType: "phone",
        value: "+4989123456",
        purpose: "guest",
        isPublic: false,
      },
    ],
  },
};

export const pmsWebRoomType = {
  roomTypeId: PMS_WEB_ROOM_TYPE_ID,
  name: "Alpine Suite",
  description: "Mountain-facing suite",
  category: "suite",
  occupancyLimits: { total: 3, adults: 2, children: 1 },
  attributes: {},
  amenities: [],
  media: [],
  baseRate: { amountDecimal: "180.00", currency: "EUR" },
  active: true,
  sortOrder: 0,
  ratePlans: [],
  rateRulesSummary: {
    minStayNights: 1,
    maxStayNights: null,
    closedToArrival: false,
    closedToDeparture: false,
    activeRuleCount: 0,
  },
  roomCount: 1,
};

const room = {
  roomId: PMS_WEB_ROOM_ID,
  roomTypeId: PMS_WEB_ROOM_TYPE_ID,
  roomNumber: "101",
  floor: "1",
  status: "available",
  sortOrder: 0,
  metadata: { roomTypeName: "Alpine Suite" },
};

/** Settings › Guest data as an account has it before anyone changes it (VAY-2420). */
export const pmsWebGuestDataSettings = {
  fields: {
    email: "optional",
    phone: "optional",
    nationality: "required",
    dateOfBirth: "required",
    documentType: "required",
    documentNumber: "required",
  },
  matching: { email: true, phone: true },
  identityRetentionDays: null,
};

export const pmsWebReservation = {
  guestBookingId: PMS_WEB_RESERVATION_ID,
  bookingReference: "VAY-ADA",
  status: "confirmed",
  source: "direct_booking",
  stay: { checkIn: "2026-08-15", checkOut: "2026-08-17", adults: 2, children: 0 },
  primaryGuest: {
    displayName: "Ada Lovelace",
    email: "ada@example.com",
    phone: "+431234567",
    countryCode: "AT",
    countryCodeRaw: null,
    countryCodeReviewRequired: false,
  },
  assignments: [
    {
      assignmentId: "assignment_ada",
      roomTypeId: PMS_WEB_ROOM_TYPE_ID,
      ratePlanId: null,
      roomId: PMS_WEB_ROOM_ID,
      roomNumber: "101",
      position: 0,
      assignmentStatus: "assigned",
      channel: "direct",
      assignedAt: "2026-08-01T10:00:00.000Z",
    },
  ],
  checkin: { completedAt: null, pendingFlags: [] },
  checkout: { completedAt: null, pendingFlags: [] },
  privateNoteCount: 0,
  additionalGuestCount: 0,
};

export const pmsWebInboxThread = {
  id: PMS_WEB_INBOX_THREAD_ID,
  version: 3,
  attentionState: "needs_attention",
  followUpAt: null,
  assignedTo: null,
  channel: "ota",
  providerChannel: "booking_com",
  guest: {
    displayName: "Ada Lovelace",
    email: "ada@example.com",
    phone: "+431234567",
  },
  conversationContext: {
    state: "linked",
    bookingId: PMS_WEB_RESERVATION_ID,
    reference: "VAY-ADA",
    stay: {
      checkIn: "2026-08-15",
      checkOut: "2026-08-17",
      nights: 2,
      adults: 2,
      children: 0,
      roomCount: 1,
      roomName: "Alpine Suite",
      roomNumber: "101",
      status: "confirmed",
    },
  },
  unreadCount: 1,
  activityAt: "2026-09-04T08:12:00.000Z",
  lastMessage: {
    preview: "Could we arrive a little early?",
    at: "2026-09-04T08:12:00.000Z",
    hasAttachments: false,
    direction: "inbound",
    undelivered: false,
  },
  replyDraftWaiting: false,
  replyRoute: {
    state: "ready",
    channel: "ota",
    providerChannel: "booking_com",
    reasonCode: null,
  },
  concierge: null,
};

export async function mockPmsWebAuthenticatedSession(
  page: Page,
  propertyId = PMS_WEB_PROPERTY_ID,
): Promise<void> {
  await page.addInitScript((propertyId) => {
    const oneHourFromNow = Date.now() + 60 * 60 * 1000;
    window.localStorage.setItem("access_token", "e2e-pms-token");
    window.localStorage.setItem("token_expires_at", String(oneHourFromNow));
    window.localStorage.setItem("isLoggedIn", "true");
    window.localStorage.setItem("userId", "user_pms_owner");
    window.localStorage.setItem("userName", "PMS Owner");
    window.localStorage.setItem("userEmail", "owner@example.com");
    window.localStorage.setItem("userType", "hotel");
    window.localStorage.setItem("userStatus", "active");
    window.localStorage.setItem("selectedHotelId", propertyId);
    window.localStorage.setItem(
      "user",
      JSON.stringify({ id: "user_pms_owner", email: "owner@example.com", type: "hotel" }),
    );
  }, propertyId);
}

// Every permission key pms-web checks, as a hotel_owner holds them, so the owner sees the whole product.
export const PMS_WEB_OWNER_PERMISSIONS = [
  "booking.addons.manage",
  "booking.addons.read",
  "booking.analytics.read",
  "booking.design.manage",
  "booking.design.read",
  "booking.flow.manage",
  "booking.flow.read",
  "booking.promos.manage",
  "booking.promos.read",
  "booking.settings.manage",
  "booking.settings.read",
  "finance.billing.manage",
  // Real owners hold both (0024, 0025); Settings → Property checks the manage key (VAY-2154).
  "hotel_catalog.setup.manage",
  "hotel_catalog.setup.read",
  "identity.staff.manage",
  "pms.calendar.manage",
  "pms.calendar.read",
  "pms.channel_manager.read",
  "pms.dashboard.finance.read",
  "pms.dashboard.operations.read",
  "pms.dashboard.read",
  "pms.finance.manage",
  "pms.finance.read",
  "pms.guest_contact.read",
  "pms.inbox.read",
  "pms.inbox.reply",
  "pms.operations.manage",
  "pms.operations.read",
  "pms.reservation.cancel",
  "pms.reservation.read",
  "pms.reservation.update",
  "pms.room_status.read",
  "pms.rooms_rates.manage",
  "pms.rooms_rates.read",
  "pms.settings.manage",
  "pms.settings.read",
];

/** The PMS's read of the guest rules' times (VAY-2455): `null` while the property has none. */
export function pmsWebStayTimes(times: { checkInTime: string; checkOutTime: string } | null) {
  return { propertyId: PMS_WEB_PROPERTY_ID, times };
}

/** A guest-rules answer (VAY-2455): the hotel first run's choices, with a spec's own times or other choices. */
export function pmsWebGuestRules(choices: Record<string, unknown> = {}) {
  return {
    current: {
      revision: "5c0f3a52-5b5e-4c3f-9a51-1f3f8d1b2c4e",
      choices: {
        defaultGuestLanguage: "en",
        childrenEnabled: true,
        adultAgeThreshold: 12,
        phoneRequired: true,
        arrivalTimeEnabled: false,
        specialRequestsEnabled: true,
        checkInTime: "15:00",
        checkOutTime: "11:00",
        ...choices,
      },
    },
  };
}

export async function mockPmsWebTargetRoutes(page: Page): Promise<void> {
  // The app layout refuses to render without self-access (VAY-1439), and the sidebar checks
  // Financials access for anyone holding pms.finance.read (VAY-1138). These owner defaults are
  // context routes, so a spec's own page.route for either wins whenever it was registered.
  await page.context().route("**/api/identity/staff/self-access", (route) =>
    route.fulfill({
      json: {
        membershipId: "pms-owner-membership",
        roleKey: "hotel_owner",
        permissions: PMS_WEB_OWNER_PERMISSIONS,
      },
    }),
  );
  await page
    .context()
    .route("**/api/finance/properties/*/financials/access**", (route) =>
      route.fulfill({ status: 200, json: { available: true } }),
    );
  // Settings asks whether AI apps are open for the account (VAY-2514): not open, so no card. A context
  // route, so a spec's own page.route wins.
  await page
    .context()
    .route("**/api/ai/settings", (route) =>
      route.fulfill({ json: { connectionsEnabled: true, available: false } }),
    );
  // The booking page's guest rules (Settings edits them) and their check-in and check-out times, which the
  // dashboard, the booking, the calendar and the check-in show (VAY-2455): none yet, so no time. Context routes, so
  // a spec's own page.route wins.
  await page
    .context()
    .route(`**/api/booking/properties/${PMS_WEB_PROPERTY_ID}/guest-rules`, (route) =>
      route.request().method() === "GET"
        ? route.fulfill({ json: { current: null } })
        : route.fallback(),
    );
  await page
    .context()
    .route(`**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/guest-stay-times`, (route) =>
      route.fulfill({ json: pmsWebStayTimes(null) }),
    );
  // Settings asks whether AI changes are on (VAY-2559) by reading their list: not here (404), so no
  // "AI changes" card. A context route, so a spec's own page.route wins.
  await page
    .context()
    .route(/\/api\/ai\/changes(\?|$)/, (route) =>
      route.fulfill({ status: 404, json: { statusCode: 404, code: "not_found" } }),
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
  // The top bar's notifications bell (VAY-2591): nothing yet. A context route, so a spec's own page.route wins.
  await page
    .context()
    .route(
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
  // The room Location box loads Google Maps when the dev server has a key (CI's is a fake, VAY-2126): never the
  // real script. A context route, so a spec's own mockGoogleMaps(page, ...) wins.
  await mockGoogleMaps(page.context());
  // The arrival popup and the check-in read Settings → Check-in and the guests' registrations
  // (VAY-2372-2374): the defaults and nothing recorded yet. Context routes, so a spec's own wins.
  await page
    .context()
    .route("**/api/pms/properties/*/check-in-settings", (route) =>
      route.request().method() === "GET"
        ? route.fulfill({ json: checkinSettingsResponse() })
        : route.fallback(),
    );
  // The check-in offers desk add-ons from the catalog (VAY-2373 D3): none unless a spec says so.
  await page
    .context()
    .route("**/api/pms/properties/*/manual-bookings/addons", (route) =>
      route.request().method() === "GET"
        ? route.fulfill({ json: { contractVersion: "pms-manual-booking.v1", addOns: [] } })
        : route.fallback(),
    );
  await page
    .context()
    .route("**/api/pms/properties/*/reservations/*/guest-registrations", (route) =>
      route.request().method() === "GET"
        ? route.fulfill({
            json: {
              guestBookingId: new URL(route.request().url()).pathname.split("/").at(-2),
              canReadIdentity: true,
              guests: [],
            },
          })
        : route.fallback(),
    );

  // The check-in edits the booker through their guest record (VAY-2420): none unless a spec says
  // so, which keeps the booker's name and contact read-only.
  await page.context().route("**/api/pms/properties/*/reservations/*/guest-profiles", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({
          json: {
            guestBookingId: new URL(route.request().url()).pathname.split("/").at(-2),
            guests: [],
          },
        })
      : route.fallback(),
  );
  // Settings › Guest data (VAY-2420): the defaults, which the owner may change.
  await page
    .context()
    .route("**/api/pms/properties/*/guest-data-settings", (route) =>
      route.request().method() === "GET"
        ? route.fulfill({ json: { settings: pmsWebGuestDataSettings, canManage: true } })
        : route.fallback(),
    );

  await page.route("**/api/pms/properties/*/reservations/*/no-show-report", (route) =>
    route.fulfill({
      json: {
        eligible: false,
        reason: "Booking.com reporting is disabled in this environment.",
        localNoShow: false,
        status: "not_reported",
        retryable: false,
        waivedFees: null,
      },
    }),
  );

  await page.route("**/api/identity/staff/members", (route) =>
    route.fulfill({
      json: {
        members: [
          {
            id: "staff_membership_ada",
            name: "Ada Lovelace",
            email: "ada@example.com",
            roleKey: "front_desk",
            propertyIds: [PMS_WEB_PROPERTY_ID],
            status: "active",
            lastActiveAt: "2026-08-24T12:00:00.000Z",
          },
        ],
      },
    }),
  );
  await page.route("**/auth/compat/pms-web-token", (route) =>
    route.fulfill({
      json: {
        accessToken: "e2e-pms-compatibility-token",
        expiresIn: 900,
        tokenType: "Bearer",
      },
    }),
  );
  await page.route("**/auth/session?surface=pms-web", (route) =>
    route.fulfill({
      json: {
        accessToken: "e2e-pms-token",
        csrfToken: "e2e-pms-csrf-token",
        organizationId: "org_pms_owner",
        workosOrganizationId: "org_workos_pms_owner",
        user: {
          id: "user_pms_owner",
          email: "owner@example.com",
          name: "PMS Owner",
          phone: "+49 89 123456",
          profilePictureUrl: "https://media.example/pms-owner.webp",
          profilePictureMediaObjectId: "media-pms-owner",
          status: "active",
          workosUserId: "workos_user_pms_owner",
        },
      },
    }),
  );
  await mockSetupChecklistUnavailable(page);
  // VAY-2246: an account that accepted its terms and DPA at sign-up, so no banner.
  await mockHotelAccountAgreements(page);
  await page.route("**/api/hotel-setup/status**", (route) =>
    route.fulfill({
      json: createAdaptiveHotelSetupStatusMock({
        entryProduct: "pms",
        organizationId: "org_pms_owner",
        organizationDisplayName: "Alpenrose Hotel Group",
        selectedTracks: ["hotel_operations"],
        propertyId: PMS_WEB_PROPERTY_ID,
        publicId: "prop_alpenrose",
        propertyDisplayName: "Alpenrose Munich",
        locationSummary: "Munich, DE",
        entryDecision: {
          propertyId: PMS_WEB_PROPERTY_ID,
          decision: "enter",
          destinationRouteKey: "pms.workspace",
          reasonCode: null,
        },
      }),
    }),
  );
  await page.route(`**/api/hotel-setup/properties/${PMS_WEB_PROPERTY_ID}/profile`, (route) => {
    if (route.request().method() !== "PUT") {
      return route.fulfill({ json: sharedPropertyProfile });
    }
    const request = readJson(route);
    if (request["expectedProfileRevision"] !== sharedPropertyProfile.profileRevision) {
      return route.fulfill({
        status: 409,
        json: {
          code: "profile_revision_conflict",
          currentRevision: sharedPropertyProfile.profileRevision,
        },
      });
    }
    const patch = isRecord(request["patch"]) ? request["patch"] : {};
    const locationPatch = isRecord(patch["location"]) ? patch["location"] : {};
    return route.fulfill({
      json: {
        propertyId: PMS_WEB_PROPERTY_ID,
        profileRevision: sharedPropertyProfile.profileRevision + 1,
        profile: {
          ...sharedPropertyProfile.profile,
          ...patch,
          location: {
            ...sharedPropertyProfile.profile.location,
            ...locationPatch,
          },
        },
      },
    });
  });
  await page.route("**/admin/module-activations", (route) =>
    route.fulfill({ json: { activations: [] } }),
  );
  await page.route("**/admin/settings/property", (route) =>
    route.fulfill({
      json: {
        default_currency: "EUR",
        check_in_from: "14:00",
        check_in_until: "22:00",
        check_out_from: "07:00",
        check_out_until: "11:00",
      },
    }),
  );
  await page.route(
    `**/api/finance/properties/${PMS_WEB_PROPERTY_ID}/financials/ota-commission-settings**`,
    async (route) => {
      if (route.request().method() === "PUT") {
        const request = readJson(route);
        const channel = new URL(route.request().url()).pathname.split("/").pop();
        await new Promise((resolve) => setTimeout(resolve, 100));
        return route.fulfill({
          status: 201,
          json: {
            contractVersion: "finance-route-contracts.v1",
            propertyId: PMS_WEB_PROPERTY_ID,
            outcome: "created",
            setting: {
              channel,
              status: "configured",
              ruleId: `rule-${channel}`,
              percentageRate: Number(request["percentageRate"]).toFixed(4),
              effectiveFrom: request["effectiveFrom"],
              effectiveTo: null,
              revision: 1,
            },
          },
        });
      }
      return route.fulfill({
        json: {
          contractVersion: "finance-route-contracts.v1",
          propertyId: PMS_WEB_PROPERTY_ID,
          settings: [
            {
              channel: "booking_com",
              status: "configured",
              ruleId: "rule-booking",
              percentageRate: "15.0000",
              effectiveFrom: "2026-08-01T10:00:00.000Z",
              effectiveTo: null,
              revision: 1,
            },
            ...["airbnb", "expedia", "agoda", "other_ota"].map((channel) => ({
              channel,
              status: "unconfigured",
              reason: "not_configured",
            })),
          ],
        },
      });
    },
  );

  await page.route(
    `**/api/booking/properties/${PMS_WEB_PROPERTY_ID}/booking-guest-policy`,
    (route) =>
      route.fulfill({
        json: {
          contractVersion: "booking-guest-policy.v1",
          organizationId: PMS_WEB_PROPERTY_ID,
          propertyId: PMS_WEB_PROPERTY_ID,
          supportedLanguages: ["en", "de", "fr", "es", "id", "nl"],
          current: null,
          composition: null,
          draft: {
            defaultGuestLanguage: null,
            childrenEnabled: null,
            adultAgeThreshold: null,
            phoneRequired: true,
            arrivalTimeEnabled: false,
            specialRequestsEnabled: true,
            checkInTime: null,
            checkOutTime: null,
          },
        },
      }),
  );
  await page.route("**/api/pms/properties", (route) => route.fulfill({ json: [propertySummary] }));
  await page.route(`**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/module-activations*`, (route) =>
    route.fulfill({
      json: {
        hotelId: PMS_WEB_PROPERTY_ID,
        canManage: true,
        supportedModules: [],
        activeModules: [],
        activations: [],
      },
    }),
  );
  await mockNavigationModules(page, PMS_WEB_PROPERTY_ID);
  await mockBookingModules(page, PMS_WEB_PROPERTY_ID);
  await page.route(
    `**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/linked-inventory-groups`,
    (route) => route.fulfill({ json: { propertyId: PMS_WEB_PROPERTY_ID, items: [] } }),
  );
  await page.route(`**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/rooms*`, (route) =>
    route.fulfill({ json: targetList([room]) }),
  );
  await page.route(`**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/room-types*`, (route) =>
    route.fulfill({ json: targetList([pmsWebRoomType]) }),
  );
  // No prices yet (the Rooms list reads the publication). A context route, so a spec's own page.route for
  // pricing-v2 wins whatever order it was registered in.
  await page
    .context()
    .route(`**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/pricing-v2`, (route) =>
      route.fulfill({ status: 404, json: { code: "not_found" } }),
    );
  // Bank-transfer and PayPal acceptance is off, as in production today (VAY-2139).
  await page
    .context()
    .route(`**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/pricing-v2/payment-methods`, (route) =>
      route.fulfill({ json: { acceptanceEnabled: false, readyMethods: [] } }),
    );
  // Card isn't ready on the booking page, as in production today (VAY-2205).
  await page
    .context()
    .route(`**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/pricing-v2/card-readiness`, (route) =>
      route.fulfill({
        json: {
          card: { ready: false, reason: "switch_off", charge: "at_booking" },
          deposits: { ready: false },
        },
      }),
    );
  // Every published rate sells (VAY-2304: nothing in the not-selling list).
  await page
    .context()
    .route(`**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/pricing-v2/not-selling`, (route) =>
      route.fulfill({
        json: { version: "pricing-rates-not-selling.v1", publishedRevision: null, rates: [] },
      }),
    );
  // Guests start in the prices' currency (VAY-2390: no "They see ≈ … first" in the Prices bar).
  await page
    .context()
    .route(`**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/pricing-v2/guest-display-rate`, (route) =>
      route.fulfill({ json: { guestDisplay: null } }),
    );
  await page.route(`**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/plan-limits`, (route) =>
    route.fulfill({
      json: {
        contractVersion: "pms-operations.v1",
        propertyId: PMS_WEB_PROPERTY_ID,
        propertyPlan: {
          propertyId: PMS_WEB_PROPERTY_ID,
          plan: "commission",
          limits: {
            maxRoomPhotosPerType: 10,
            maxAddons: 3,
            guestContactAccess: "after_acceptance",
          },
        },
      },
    }),
  );
  await page.route(`**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/calendar?*`, (route) => {
    const stayDate = new URL(route.request().url()).searchParams.get("from") ?? "2026-08-15";
    return route.fulfill({
      json: {
        contractVersion: "pms-operations.v1",
        propertyId: PMS_WEB_PROPERTY_ID,
        days: [
          {
            stayDate,
            roomTypeId: PMS_WEB_ROOM_TYPE_ID,
            totalCount: 1,
            assignedCount: 1,
            occupiedCount: 1,
            blockedCount: 0,
            availableCount: 0,
            assignmentRefs: ["assignment_ada"],
            status: "open",
          },
        ],
        sourceFreshness: {},
      },
    });
  });
  await page.route(`**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/room-blocks*`, (route) =>
    route.fulfill({ json: targetList([]) }),
  );
  await page.route(`**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/reservations*`, (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith(`/reservations/${PMS_WEB_RESERVATION_ID}`)) {
      return route.fulfill({
        json: {
          contractVersion: "pms-operations.v1",
          propertyId: PMS_WEB_PROPERTY_ID,
          item: pmsWebReservation,
          sourceFreshness: {},
        },
      });
    }
    return route.fulfill({
      json: {
        ...targetList([pmsWebReservation]),
        pagination: { total: 1, limit: 500, offset: 0 },
      },
    });
  });
  // The test booking's own read: the Inbox's guest panel reads its payment (VAY-2650). A spec's
  // later route for this path still wins.
  await page.route(
    `**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/reservations/${PMS_WEB_RESERVATION_ID}`,
    (route) =>
      route.request().method() === "GET"
        ? route.fulfill({
            json: {
              contractVersion: "pms-operations.v1",
              propertyId: PMS_WEB_PROPERTY_ID,
              item: pmsWebReservation,
              sourceFreshness: {},
            },
          })
        : route.fallback(),
  );
  // VAY-2360 part 3: no extras asked for after booking.
  await page.route(
    `**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/reservations/*/extras-request`,
    (route) => route.fulfill({ json: { version: "booking-extras-requests.v1", items: [] } }),
  );
  await page.route(`**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/profile`, async (route) => {
    if (route.request().method() === "PATCH") {
      return route.fulfill({ json: { ...propertyProfile, ...readJson(route) } });
    }
    return route.fulfill({ json: propertyProfile });
  });
  await page.route(`**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/payment-settings`, async (route) =>
    route.fulfill({
      json: {
        paymentSettings: {
          stripeConnectAccountId: null,
          stripeConnectOnboarded: false,
          platformFeeType: "percentage",
          platformFeeValue: 0,
          payAtPropertyEnabled: true,
          onlineCardPayment: false,
          bankTransfer: false,
          xenditPaymentsEnabled: false,
          paymentProvider: "stripe",
          xenditChannelCode: null,
          xenditAccountNumber: null,
          xenditAccountHolderName: null,
          defaultCurrency: "EUR",
          ...readJson(route),
        },
        cancellationPolicy: {
          freeCancellationDays: 7,
          partialRefundPct: 50,
        },
      },
    }),
  );
  let bookingAcceptanceMode = "instant";
  await page.route(
    `**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/booking-acceptance`,
    async (route) => {
      if (route.request().method() === "PUT") {
        bookingAcceptanceMode = String(readJson(route)["acceptanceMode"]);
      }
      return route.fulfill({
        json: {
          propertyId: PMS_WEB_PROPERTY_ID,
          acceptanceMode: bookingAcceptanceMode,
        },
      });
    },
  );
  await page.route(`**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/same-day-booking`, (route) =>
    route.fulfill({
      json: {
        contractVersion: "same-day-booking-policy.v1",
        propertyId: PMS_WEB_PROPERTY_ID,
        enabled: true,
        cutoffLocalTime: "18:00",
        propertyTimeZone: "Europe/Berlin",
      },
    }),
  );
  await page.route(
    `**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/calendar-settings`,
    async (route) =>
      route.fulfill({
        json: {
          autoRearrangeEnabled: true,
          autoOpenEnabled: false,
          autoOpenMode: "rolling",
          autoOpenMonths: 18,
          autoOpenFixedMonth: null,
          autoOpenThrough: null,
          autoOpenWarnings: [],
          ...readJson(route),
        },
      }),
  );
  let autoOpenSetting = {
    contractVersion: "pms-calendar-auto-open.v1" as const,
    propertyId: PMS_WEB_PROPERTY_ID,
    revision: 3,
    enabled: false,
    mode: "rolling" as "rolling" | "fixed",
    rollingMonths: 18 as number | null,
    fixedEndMonth: null as string | null,
    updatedAt: "2026-09-03T08:00:00.000Z",
  };
  await page.route(`**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/calendar-auto-open`, (route) => {
    const isUpdate = route.request().method() === "PATCH";
    if (isUpdate) {
      const body = readJson(route);
      autoOpenSetting = {
        ...autoOpenSetting,
        revision: autoOpenSetting.revision + 1,
        enabled: Boolean(body["enabled"]),
        mode: body["mode"] === "fixed" ? "fixed" : "rolling",
        rollingMonths: typeof body["rollingMonths"] === "number" ? body["rollingMonths"] : null,
        fixedEndMonth: typeof body["fixedEndMonth"] === "string" ? body["fixedEndMonth"] : null,
        updatedAt: "2026-09-03T08:05:00.000Z",
      };
    }
    const targetOpenThrough = autoOpenSetting.enabled
      ? autoOpenSetting.mode === "rolling" && autoOpenSetting.rollingMonths === 24
        ? "2028-09-30"
        : "2028-03-31"
      : null;
    return route.fulfill({
      json: {
        contractVersion: "pms-calendar-auto-open.v1",
        setting: autoOpenSetting,
        horizon: {
          propertyTimeZone: "Europe/Berlin",
          propertyLocalDate: "2026-09-03",
          targetOpenThrough,
        },
        warnings: autoOpenSetting.enabled
          ? [
              {
                code: "missing_rate",
                roomTypeId: PMS_WEB_ROOM_TYPE_ID,
                from: "2028-09-01",
                through: "2028-09-30",
              },
            ]
          : [],
        setupError: null,
        ...(isUpdate ? { outcome: "updated", enqueueIntentId: "calendar-auto-open-intent-1" } : {}),
      },
    });
  });
  await page.route(`**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/channex`, (route) =>
    route.fulfill({ json: pmsWebChannexSnapshot }),
  );
  await page.route(`**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/channex/alerts`, (route) =>
    route.fulfill({ json: [] }),
  );
  await page.route(`**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/channel-manager`, (route) =>
    route.fulfill({ json: pmsWebChannelManagerView }),
  );
  // VAY-2659: self-serve is open only to the pilot hotel; every other hotel reads `available: false`,
  // and the Channel manager stays as it was.
  await page.route(
    `**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/channel-manager/self-serve`,
    (route) => route.fulfill({ json: { available: false, owner: true, canStart: false } }),
  );
  // VAY-2744: no open channel problem, so the dashboard shows no Channel problems card.
  await page.route(
    `**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/channel-manager/problems`,
    (route) => route.fulfill({ json: { problems: [] } }),
  );
  // VAY-2694: nothing is on sale on Booking.com or Airbnb, so no save asks before closing an offer there.
  await page.route(
    `**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/channel-manager/sold-offers`,
    (route) => route.fulfill({ json: { offers: [] } }),
  );
  let inboxThread = { ...pmsWebInboxThread };
  let providerActionAccepted = false;
  let inboxTimeline: Array<Record<string, unknown>> = [
    {
      kind: "message",
      message: {
        id: "message_inbound_ada",
        direction: "inbound",
        sender: { type: "guest", name: "Ada Lovelace" },
        text: "Could we arrive a little early?",
        occurredAt: "2026-09-04T08:12:00.000Z",
        readAt: null,
        attachments: [],
        delivery: null,
      },
    },
  ];
  await page.route(`**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/messaging/unread-count`, (route) =>
    route.fulfill({
      json: {
        contractVersion: "native-guest-inbox.v2",
        propertyId: PMS_WEB_PROPERTY_ID,
        threadCount: inboxThread.unreadCount > 0 ? 1 : 0,
        messageCount: inboxThread.unreadCount,
        attentionCounts: {
          needsAttention: inboxThread.attentionState === "needs_attention" ? 1 : 0,
          followUp: inboxThread.attentionState === "follow_up" ? 1 : 0,
        },
      },
    }),
  );
  await page.route(
    `**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/messaging/direct-bookings`,
    (route) =>
      route.fulfill({
        json: {
          contractVersion: "native-guest-inbox.v2",
          propertyId: PMS_WEB_PROPERTY_ID,
          items: [
            {
              guestBookingId: PMS_WEB_RESERVATION_ID,
              bookingReference: pmsWebReservation.bookingReference,
              source: "direct_booking",
              status: "confirmed",
              primaryGuest: {
                displayName: pmsWebReservation.primaryGuest.displayName,
              },
              stay: pmsWebReservation.stay,
            },
          ],
        },
      }),
  );
  // VAY-2605: a Booking.com or Airbnb booking has no Inbox conversation unless a spec mocks one.
  await page.route(
    `**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/messaging/bookings/*/conversation`,
    (route) =>
      route.fulfill({
        json: {
          contractVersion: "native-guest-inbox.v2",
          propertyId: PMS_WEB_PROPERTY_ID,
          bookingId: decodeURIComponent(
            new URL(route.request().url()).pathname.split("/").at(-2) ?? "",
          ),
          conversation: null,
        },
      }),
  );
  await page.route(
    `**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/messaging/quick-replies**`,
    (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/preview")) {
        return route.fulfill({
          json: {
            contractVersion: "native-guest-inbox.v2",
            propertyId: PMS_WEB_PROPERTY_ID,
            threadId: PMS_WEB_INBOX_THREAD_ID,
            quickReplyId: "quick_reply_arrival",
            renderedText: "Early check-in is subject to availability. We will let you know.",
            unresolvedVariables: [],
            composerUseAllowed: true,
          },
        });
      }
      return route.fulfill({
        json: {
          contractVersion: "native-guest-inbox.v2",
          propertyId: PMS_WEB_PROPERTY_ID,
          items: [
            {
              id: "quick_reply_arrival",
              name: "Early arrival",
              text: "Early check-in is subject to availability. We will let you know.",
              approvedVariables: [],
              version: 1,
              createdAt: "2026-09-04T08:00:00.000Z",
              updatedAt: "2026-09-04T08:00:00.000Z",
            },
          ],
        },
      });
    },
  );
  await page.route(`**/api/pms/properties/${PMS_WEB_PROPERTY_ID}/messaging/threads**`, (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const basePath = `/api/pms/properties/${PMS_WEB_PROPERTY_ID}/messaging/threads`;
    const suffix = url.pathname.slice(basePath.length);

    if (request.method() === "GET" && suffix === "") {
      const attentionState = url.searchParams.get("attentionState") ?? "needs_attention";
      return route.fulfill({
        json: {
          contractVersion: "native-guest-inbox.v2",
          items: inboxThread.attentionState === attentionState ? [inboxThread] : [],
          nextCursor: null,
        },
      });
    }
    if (request.method() === "POST" && suffix === "") {
      return route.fulfill({
        status: 200,
        json: {
          contractVersion: "native-guest-inbox.v2",
          propertyId: PMS_WEB_PROPERTY_ID,
          bookingId: PMS_WEB_RESERVATION_ID,
          created: false,
          thread: inboxThread,
        },
      });
    }
    if (request.method() === "GET" && suffix === `/${PMS_WEB_INBOX_THREAD_ID}`) {
      return route.fulfill({
        json: {
          contractVersion: "native-guest-inbox.v2",
          thread: inboxThread,
          availableProviderActions: providerActionAccepted ? [] : ["booking_com_no_reply_needed"],
          timeline: inboxTimeline,
          previousCursor: null,
        },
      });
    }
    if (request.method() === "POST" && suffix.endsWith("/read")) {
      inboxThread = { ...inboxThread, unreadCount: 0 };
      return route.fulfill({
        json: {
          contractVersion: "native-guest-inbox.v2",
          propertyId: PMS_WEB_PROPERTY_ID,
          threadId: PMS_WEB_INBOX_THREAD_ID,
          readThroughMessageId: "message_inbound_ada",
          unreadCount: 0,
        },
      });
    }
    if (request.method() === "POST" && suffix.endsWith("/done")) {
      inboxThread = {
        ...inboxThread,
        attentionState: "done",
        followUpAt: null,
        version: inboxThread.version + 1,
      };
      return route.fulfill({
        json: {
          contractVersion: "native-guest-inbox.v2",
          propertyId: PMS_WEB_PROPERTY_ID,
          threadId: PMS_WEB_INBOX_THREAD_ID,
          attentionState: inboxThread.attentionState,
          followUpAt: null,
          threadVersion: inboxThread.version,
        },
      });
    }
    if (request.method() === "POST" && suffix.endsWith("/reopen")) {
      inboxThread = {
        ...inboxThread,
        attentionState: "needs_attention",
        followUpAt: null,
        version: inboxThread.version + 1,
      };
      return route.fulfill({
        json: {
          contractVersion: "native-guest-inbox.v2",
          propertyId: PMS_WEB_PROPERTY_ID,
          threadId: PMS_WEB_INBOX_THREAD_ID,
          attentionState: inboxThread.attentionState,
          followUpAt: null,
          threadVersion: inboxThread.version,
        },
      });
    }
    if (request.method() === "POST" && suffix.endsWith("/notes")) {
      const body = readJson(route);
      const note = {
        id: `note_${inboxTimeline.length}`,
        author: { membershipId: "staff_membership_ada", displayName: "PMS Owner" },
        text: String(body["text"] ?? ""),
        occurredAt: "2026-09-04T08:20:00.000Z",
      };
      inboxThread = { ...inboxThread, version: inboxThread.version + 1 };
      inboxTimeline = [...inboxTimeline, { kind: "internal_note", note }];
      return route.fulfill({
        status: 201,
        json: {
          contractVersion: "native-guest-inbox.v2",
          propertyId: PMS_WEB_PROPERTY_ID,
          threadId: PMS_WEB_INBOX_THREAD_ID,
          note,
          threadVersion: inboxThread.version,
        },
      });
    }
    if (request.method() === "POST" && suffix.endsWith("/messages")) {
      const body = readJson(route);
      inboxThread = { ...inboxThread, version: inboxThread.version + 1 };
      const messageId = `message_outbound_${inboxThread.version}`;
      const delivery = {
        state: "queued",
        channel: "ota",
        reasonCode: null,
        providerAcknowledgedAt: null,
      };
      inboxTimeline = [
        ...inboxTimeline,
        {
          kind: "message",
          message: {
            id: messageId,
            direction: "outbound",
            sender: { type: "property_user", name: "You" },
            text: String(body["text"] ?? ""),
            occurredAt: "2026-09-04T08:25:00.000Z",
            readAt: null,
            attachments: [],
            delivery,
          },
        },
      ];
      return route.fulfill({
        status: 202,
        json: {
          contractVersion: "native-guest-inbox.v2",
          propertyId: PMS_WEB_PROPERTY_ID,
          threadId: PMS_WEB_INBOX_THREAD_ID,
          messageId,
          threadVersion: inboxThread.version,
          delivery,
          acceptedAt: "2026-09-04T08:25:00.000Z",
          echoedText: body["text"],
        },
      });
    }
    if (request.method() === "POST" && suffix.endsWith("/assist")) {
      const body = readJson(route);
      const kind = String(body["kind"]);
      return route.fulfill({
        json: {
          contractVersion: "native-guest-inbox.v2",
          propertyId: PMS_WEB_PROPERTY_ID,
          threadId: PMS_WEB_INBOX_THREAD_ID,
          kind,
          assistedText:
            kind === "summarize"
              ? "The guest is asking about early arrival."
              : "We will gladly check early-arrival availability for you.",
          attribution: "ai_assisted",
          reviewRequired: true,
          basedThroughMessageId: "message_inbound_ada",
        },
      });
    }
    if (request.method() === "POST" && suffix.endsWith("/provider-actions/no-reply-needed")) {
      providerActionAccepted = true;
    }
    return route.fulfill({
      status: 202,
      json: {
        contractVersion: "native-guest-inbox.v2",
        propertyId: PMS_WEB_PROPERTY_ID,
        threadId: PMS_WEB_INBOX_THREAD_ID,
        acceptedAt: "2026-09-04T08:30:00.000Z",
      },
    });
  });
}

function targetList<T>(items: T[]) {
  return {
    contractVersion: "pms-operations.v1",
    propertyId: PMS_WEB_PROPERTY_ID,
    items,
    sourceFreshness: {},
  };
}

function readJson(route: Route): Record<string, unknown> {
  try {
    return route.request().postDataJSON() as Record<string, unknown>;
  } catch {
    return {};
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** VAY-2078, VAY-2423: Inbox, Reviews and Guests sidebar switches, all on unless a spec
 * overrides the route. */
export async function mockNavigationModules(
  page: Page,
  propertyId: string,
  activeModules: string[] = ["inbox", "reviews", "guests"],
): Promise<void> {
  await page.route(
    new RegExp(
      `/api/pms/properties/${propertyId}/navigation-modules(?:/(?:inbox|reviews|guests))?$`,
    ),
    (route) =>
      route.request().method() === "PATCH"
        ? route.fulfill({
            json: {
              ...route.request().postDataJSON(),
              activatedAt: null,
              deactivatedAt: null,
              updatedAt: "2026-10-09T00:00:00.000Z",
            },
          })
        : route.fulfill({
            json: {
              hotelId: propertyId,
              canManage: true,
              supportedModules: ["inbox", "reviews", "guests"],
              activeModules,
              activations: [],
            },
          }),
  );
}
