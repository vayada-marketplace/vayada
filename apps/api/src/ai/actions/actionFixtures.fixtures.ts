// One fixture per registered AI action (VAY-2507): how to mount its route on fake storage, what to
// ask, and which values must never leave. The generated safety tests run every action through its
// real route with these. A registered action without a fixture fails CI.
import type { PermissionKey } from "@vayada/backend-auth";

import type { buildApp } from "../../app.js";
import type { PmsOperationsReadRepository } from "../../domains/pmsOperationsReadModel.js";
import { FORBIDDEN, WORLD, worldAuthorization } from "./actionTestWorld.fixtures.js";
import { combinedAppOptions } from "./combinedFixtures.fixtures.js";

type AppOptions = NonNullable<Parameters<typeof buildApp>[0]>;

export type ActionFixture = {
  /** The action's key, e.g. "rooms_list@1". */
  action: string;
  /** buildApp options that mount the route on fake storage. Plant FORBIDDEN in dropped fields. */
  appOptions: () => Partial<AppOptions>;
  /** The input for a property (ignored by actions without a property). */
  input: (propertyId: string) => Record<string, unknown>;
  /** Permissions the route needs besides the action's own key. */
  alsoNeeds?: readonly PermissionKey[];
  /** Actions without a property in the route: the property ids an answer covers. */
  propertyIdsIn?: (data: unknown) => string[];
};

const room = (propertyId: string, n: number) => ({
  roomId: `room-${propertyId.slice(-2)}-${n}`,
  roomTypeId: `type-${propertyId.slice(-2)}`,
  roomNumber: `${n}01`,
  floor: `${n}`,
  status: "available",
  sortOrder: n,
  metadata: { note: FORBIDDEN, guest: FORBIDDEN },
});

const block = (propertyId: string) => ({
  blockId: `block-${propertyId.slice(-2)}`,
  version: FORBIDDEN,
  roomTypeId: `type-${propertyId.slice(-2)}`,
  roomId: null,
  startsOn: "2026-12-01",
  endsOn: "2026-12-02",
  blockedCount: 1,
  reason: `${FORBIDDEN}: staff free text`,
  status: "active",
  kind: "linked_booking",
  sourceRoomTypeId: null,
  sourceRoomTypeName: FORBIDDEN,
  sourceSummary: `${FORBIDDEN} Booking B-123`,
  protected: false,
});

/** The booking every reservation fixture returns. */
const GUEST_BOOKING = "eeeeeeee-0000-4000-8000-000000000001";

/** A booking as the reservation reads return it, with every dropped field planted. */
const reservation = (propertyId: string) => ({
  guestBookingId: GUEST_BOOKING,
  bookingReference: "PMS-7K2Q9",
  status: "confirmed",
  source: "channel",
  stay: { checkIn: "2026-12-14", checkOut: "2026-12-16", adults: 2, children: 1 },
  primaryGuest: {
    displayName: FORBIDDEN,
    email: FORBIDDEN,
    phone: FORBIDDEN,
    countryCode: FORBIDDEN,
    specialRequests: FORBIDDEN,
  },
  addOns: [
    {
      // The booking's own add-on line: booking_check_out names it (VAY-2525).
      selectionId: `selection-${propertyId.slice(-2)}-1`,
      addonId: `addon-${propertyId.slice(-2)}`,
      name: "Breakfast",
      quantity: 2,
      serviceDates: ["2026-12-15"],
    },
  ],
  assignments: [
    {
      // The booking's own room line: booking_room_move names it (VAY-2525).
      assignmentId: `line-${propertyId.slice(-2)}-1`,
      roomTypeId: `type-${propertyId.slice(-2)}`,
      ratePlanId: FORBIDDEN,
      pricingOfferId: FORBIDDEN,
      childAgesAtCheckIn: [7],
      bookedCancellation: { kind: "flexible", terms: { note: FORBIDDEN } },
      roomId: `room-${propertyId.slice(-2)}-1`,
      roomNumber: "101",
      position: 0,
      assignmentStatus: "assigned",
      channel: "booking_com",
      assignedAt: "2026-12-01T09:00:00.000Z",
      // Only vayada reads it, for a room move's expected version.
      version: FORBIDDEN,
      stay: { checkIn: "2026-12-14", checkOut: "2026-12-16", adults: 2, children: 1 },
      nightly: [{ stayDate: "2026-12-14", amount: FORBIDDEN }],
      externalReservationId: FORBIDDEN,
    },
  ],
  // The check-in page stores flag labels that name the guests (VAY-2509 review).
  checkin: { completedAt: null, pendingFlags: [`Registration details missing: ${FORBIDDEN}`] },
  checkout: { completedAt: null, pendingFlags: [FORBIDDEN] },
  privateNoteCount: 3,
  additionalGuestCount: 1,
  cancellationOutcome: { kept: FORBIDDEN },
  cardRefund: { status: FORBIDDEN },
  bookedAt: "2026-12-01T08:59:00.000Z",
  mealDescription: FORBIDDEN,
  bookedOffer: { roomTypeId: `type-${propertyId.slice(-2)}`, roomName: FORBIDDEN },
  roomLines: [{ label: FORBIDDEN }],
  roomCount: 1,
  pricing: { totalAmount: FORBIDDEN, balanceAmount: FORBIDDEN, amountStatus: "recorded" },
  payment: { method: FORBIDDEN, status: FORBIDDEN },
  hostResponseDeadlineAt: "2026-12-02T09:00:00.000Z",
  awaitingHotelPaymentConfirmation: true,
});

const pmsOperationsRepository = {
  async listRoomTypesByPropertyId(propertyId: string) {
    return {
      items: [
        {
          roomTypeId: `type-${propertyId.slice(-2)}`,
          version: FORBIDDEN,
          name: "Pool Villa",
          description: FORBIDDEN,
          category: null,
          occupancyLimits: {},
          attributes: { note: FORBIDDEN },
          amenities: [FORBIDDEN],
          media: [{ url: FORBIDDEN }],
          baseRate: { amountDecimal: FORBIDDEN, currency: "EUR" },
          active: true,
          sortOrder: 0,
          ratePlans: [],
          rateRulesSummary: { note: FORBIDDEN },
          roomCount: 1,
        },
      ],
      sourceFreshness: { roomTypes: FORBIDDEN },
    };
  },
  async listRoomsByPropertyId(propertyId: string) {
    return {
      items: [room(propertyId, 1), room(propertyId, 2)],
      sourceFreshness: { rooms: FORBIDDEN },
    };
  },
  async listCalendarDaysByPropertyId(propertyId: string, range: { from: string; to: string }) {
    return {
      items: [
        {
          stayDate: range.from,
          roomTypeId: `type-${propertyId.slice(-2)}`,
          totalCount: 4,
          assignedCount: 1,
          occupiedCount: 1,
          blockedCount: 1,
          availableCount: 2,
          status: "limited",
          blocks: [block(propertyId)],
          assignmentRefs: [FORBIDDEN],
          sourceFreshness: { calendar: FORBIDDEN },
        },
      ],
      sourceFreshness: { calendar: FORBIDDEN },
    };
  },
  async listReservationsByPropertyId(propertyId: string) {
    return { items: [reservation(propertyId)], total: 1, sourceFreshness: { r: FORBIDDEN } };
  },
  async listReservationsOverlappingStayRangeByPropertyId(propertyId: string) {
    return { items: [reservation(propertyId)], total: 1, sourceFreshness: { r: FORBIDDEN } };
  },
  async findReservationByGuestBookingId(propertyId: string, guestBookingId: string) {
    return guestBookingId === GUEST_BOOKING ? reservation(propertyId) : null;
  },
} as unknown as PmsOperationsReadRepository;

/** The PMS Channel manager page's read (VAY-2606), with the OTA codes and retries planted. */
const channelManagerView = (propertyId: string) => ({
  contractVersion: "pms-channel-manager-view.v1",
  propertyId,
  connection: { status: "degraded" },
  channels: { booking_com: { otaPropertyId: FORBIDDEN, markup: FORBIDDEN } },
  rooms: [{ targetId: FORBIDDEN, roomTypeName: FORBIDDEN }],
  sync: {
    prices: { status: "retrying", lastSuccessAt: "2026-12-01T08:00:00.000Z", retryAt: FORBIDDEN },
    bookings: {
      status: "ok",
      lastCheckedAt: "2026-12-01T09:00:00.000Z",
      latest: {
        channel: FORBIDDEN,
        roomTypeName: FORBIDDEN,
        checkIn: FORBIDDEN,
        checkOut: FORBIDDEN,
      },
    },
  },
  problems: [
    {
      id: `alert-${propertyId.slice(-2)}`,
      eventType: "booking_unmapped_room",
      channel: "BookingCom",
      roomTypeName: "Deluxe Double",
      dateFrom: "2026-12-14",
      dateTo: "2026-12-16",
      reference: FORBIDDEN,
      errorType: "unmapped_room",
      firstOccurredAt: "2026-12-01T07:00:00.000Z",
      acknowledgedAt: null,
      recoveryRound: 1,
      recoveryRunning: false,
    },
  ],
});

const shared_identity = {
  taskId: "shared_identity",
  ownerProgress: "not_started",
  readiness: "actionable",
  reasonCodes: ["shared_identity_incomplete"],
  sourceRevision: "1",
  freshness: "fresh",
};

/** Every route the combined actions and their internal reads use (VAY-2509). */
function combined(): Partial<AppOptions> {
  return combinedAppOptions(pmsOperationsRepository, channelManagerView);
}

/** VAY-2527: one Inbox conversation, guest data and staff details planted where they must not leave. */
const INBOX_THREAD = "eeeeeeee-0000-4000-8000-0000000000a1";
const inboxThread = (id: string) => ({
  id,
  version: 4,
  attentionState: "needs_attention",
  followUpAt: null,
  assignedTo: { membershipId: FORBIDDEN, displayName: FORBIDDEN },
  channel: "ota",
  providerChannel: "booking.com",
  guest: { displayName: FORBIDDEN, email: FORBIDDEN, phone: FORBIDDEN },
  conversationContext: {
    state: "linked",
    bookingId: GUEST_BOOKING,
    reference: "PMS-7K2Q9",
    stay: {
      checkIn: "2026-12-10",
      checkOut: "2026-12-12",
      nights: 2,
      adults: 2,
      children: 0,
      roomCount: 1,
      roomName: FORBIDDEN,
      roomNumber: FORBIDDEN,
      status: "confirmed",
    },
  },
  unreadCount: 1,
  activityAt: "2026-12-01T09:00:00.000Z",
  lastMessage: { preview: FORBIDDEN, at: "2026-12-01T09:00:00.000Z", hasAttachments: false },
  replyRoute: { state: "ready", channel: "ota", providerChannel: "booking.com", reasonCode: null },
  concierge: null,
});
const inboxReadPort = {
  async listThreads(input: { propertyId: string }) {
    return {
      ok: true,
      value: {
        propertyId: input.propertyId,
        items: [{ propertyId: input.propertyId, thread: inboxThread(INBOX_THREAD) }],
        nextCursor: "cursor-2",
      },
    };
  },
  async getThread(input: { propertyId: string; threadId: string }) {
    const at = "2026-12-01T09:00:00.000Z";
    const item = (value: unknown) => ({
      propertyId: input.propertyId,
      threadId: input.threadId,
      item: value,
    });
    return {
      ok: true,
      value: {
        propertyId: input.propertyId,
        thread: inboxThread(input.threadId),
        availableProviderActions: [],
        timeline: [
          item({
            kind: "message",
            message: {
              id: "eeeeeeee-0000-4000-8000-0000000000a2",
              direction: "inbound",
              sender: { type: "guest", name: FORBIDDEN },
              text: FORBIDDEN,
              occurredAt: at,
              readAt: null,
              attachments: [],
              delivery: null,
            },
          }),
          item({
            kind: "message",
            message: {
              id: "eeeeeeee-0000-4000-8000-0000000000a5",
              direction: "outbound",
              sender: { type: "property_user", name: FORBIDDEN },
              text: FORBIDDEN,
              occurredAt: at,
              readAt: null,
              attachments: [],
              delivery: {
                state: "sent",
                channel: "ota",
                reasonCode: null,
                providerAcknowledgedAt: at,
              },
            },
          }),
          item({
            kind: "internal_note",
            note: {
              id: "eeeeeeee-0000-4000-8000-0000000000a3",
              author: { membershipId: FORBIDDEN, displayName: FORBIDDEN },
              text: FORBIDDEN,
              occurredAt: at,
            },
          }),
        ],
        previousCursor: "cursor-1",
      },
    };
  },
  async unreadCount(propertyId: string) {
    return { propertyId, threadCount: 1, messageCount: 1 };
  },
} as unknown as AppOptions["pmsInboxReadPort"];
const inboxDraftPort = {
  async find() {
    return {
      id: "eeeeeeee-0000-4000-8000-0000000000a4",
      text: FORBIDDEN,
      createdAt: "2026-12-01T09:05:00.000Z",
      basedThroughMessageId: "eeeeeeee-0000-4000-8000-0000000000a2",
      madeByAi: { forUserId: FORBIDDEN, forName: FORBIDDEN },
    };
  },
} as unknown as AppOptions["pmsInboxReplyDraftPort"];

/** VAY-2527: one guest review, the reviewer's name, text and staff details planted. */
const REVIEW_ID = "dddddddd-0000-4000-8000-0000000000e1";
const plantedReview = {
  reviewId: REVIEW_ID,
  channel: "booking.com",
  guestDisplayName: FORBIDDEN,
  rating: "8.0",
  body: FORBIDDEN,
  replyBody: FORBIDDEN,
  hasReply: true,
  reviewedAt: "2026-12-01T09:00:00.000Z",
  updatedAt: "2026-12-01T09:00:00.000Z",
  replySubmission: { state: "failed", draft: FORBIDDEN, reason: FORBIDDEN },
  replyDraft: {
    id: "eeeeeeee-0000-4000-8000-0000000000b4",
    text: FORBIDDEN,
    createdAt: "2026-12-01T09:05:00.000Z",
    madeByAi: { forUserId: FORBIDDEN, forName: FORBIDDEN },
  },
};
const reviewRepository = {
  async list() {
    return { items: [plantedReview], total: 1 };
  },
  async get(_context: unknown, _propertyId: string, reviewId: string) {
    return reviewId === REVIEW_ID ? plantedReview : null;
  },
} as unknown as AppOptions["pmsReviewRepository"];

/**
 * VAY-2724: the booking page's publication review as setup_status_get reads it: one missing step
 * blocking two rooms (listed once), one the hotel only waits for; the hashes and sources stay.
 */
function publicationReview(): Partial<AppOptions> {
  const blocker = (code: string, kind: string, owningStepId: string, message: string) => ({
    code,
    message,
    kind,
    product: "booking",
    groupId: "rooms_rates",
    owningStepId,
    source: { ownerDomain: "pms", entityType: FORBIDDEN, entityId: FORBIDDEN, revision: "1" },
  });
  return {
    bookingPublication: {
      propertyAccessRepository: worldAuthorization([]).auth.propertyAccessRepository,
      publicSiteServesPublications: true,
      readinessProvider: {
        async getBookingReadiness({ propertyId }) {
          return {
            outcome: "evaluated",
            contractVersion: "onboarding-product-readiness.v1",
            propertyId,
            product: "booking",
            status: "blocked",
            sourceManifest: { sources: [{ entityId: FORBIDDEN }] },
            groups: [
              {
                groupId: "rooms_rates",
                status: "blocked",
                steps: [
                  {
                    owningStepId: "rooms",
                    status: "blocked",
                    entities: [1, 2].map((n) => ({
                      source: { entityId: `${FORBIDDEN}-${n}` },
                      status: "blocked",
                      blockers: [
                        blocker(
                          "room_photo_required",
                          "user_fixable",
                          "rooms",
                          "Add at least one room photo before publishing.",
                        ),
                      ],
                    })),
                  },
                  {
                    owningStepId: "present_hotel",
                    status: "pending",
                    entities: [
                      {
                        source: { entityId: FORBIDDEN },
                        status: "pending",
                        blockers: [
                          blocker(
                            "hotel_public_media_processing",
                            "external_pending",
                            "present_hotel",
                            "Your hotel photos are still being processed.",
                          ),
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
            evaluatedAt: "2026-12-18T10:00:00.000Z",
            sourceManifestHash: `sha256:${"a".repeat(64)}`,
            readinessHash: `sha256:${"b".repeat(64)}`,
          } as never;
        },
      },
      repository: {
        async requestPublication() {
          throw new Error("a read never publishes");
        },
        async getPublicationStatus() {
          return null;
        },
        async getPublicationReview(input) {
          return {
            propertyId: input.propertyId,
            activeContentRevisionId: null,
            publishedUrl: FORBIDDEN,
            recoveredOperation: null,
            latestOperation: {
              operationId: FORBIDDEN,
              propertyId: input.propertyId,
              status: "failed",
              expectedActiveContentRevisionId: null,
              resultContentRevisionId: null,
              failureCode: FORBIDDEN,
              requestedAt: "2026-12-18T09:00:00.000Z",
              updatedAt: "2026-12-18T09:00:00.000Z",
              completedAt: "2026-12-18T09:01:00.000Z",
            },
          } as never;
        },
      },
    },
  };
}

const PHOTO = "eeeeeeee-0000-4000-8000-0000000000f1";

/** VAY-2742: the hotel's cover and gallery, in setup's "Present your hotel" step. */
function hotelPhotos(media: {
  coverMediaObjectId: string | null;
  galleryMediaObjectIds: string[];
}): Partial<AppOptions> {
  return {
    hotelCatalogStep1: {
      repository: {
        async getState({ propertyId }: { propertyId: string }) {
          return {
            readModel: {
              contractVersion: "hotel-catalog-step1.v1",
              propertyId,
              displayName: FORBIDDEN,
              profileRevision: 2,
              supportedLocales: ["en"],
              profile: {
                locale: "en",
                shortDescription: `${FORBIDDEN}: a quiet villa above the rice fields, near the beach.`,
                publicSlug: FORBIDDEN.toLowerCase(),
                amenities: { reviewed: true, keys: ["wifi"] },
                media,
              },
              baseRevisions: {
                "hotel_catalog.profile": "profile:2",
                "hotel_catalog.media": "profile:2",
                "hotel_catalog.amenities": "profile:2",
              },
            },
            presentationAssignments: [],
          };
        },
        async close() {},
      },
      mediaCommands: {},
    },
  } as unknown as Partial<AppOptions>;
}

/** VAY-2742: one room type with a photo, one without, one whose photos can't be read. */
const roomPhotos = (): Partial<AppOptions> =>
  ({
    pmsRoomPublication: {
      snapshotPort: {
        async getRoomPublicationSnapshot({ propertyId }: { propertyId: string }) {
          const room = (n: number, name: string, media: unknown[]) => ({
            propertyId,
            roomTypeId: `eeeeeeee-0000-4000-8000-0000000000a${n}`,
            facts: {
              name,
              description: FORBIDDEN,
              category: "villa",
              occupancy: { maxGuests: 2, maxAdults: 2, maxChildren: 0 },
              beds: [{ type: "double", quantity: 1 }],
              bedrooms: 1,
              bathrooms: 1,
              bathroomType: "private",
              size: null,
            },
            activeUnitCount: 1,
            media,
            amenities: ["wifi"],
            sourceRevisions: {
              roomFactsRevision: 1,
              roomUnitsRevision: 1,
              roomMediaRevision: 1,
              roomAmenitiesRevision: 2,
            },
            sourceRevision: `${FORBIDDEN}-${n}`,
          });
          const rooms = [
            room(1, "Pool Villa", [
              {
                mediaObjectId: PHOTO,
                altText: FORBIDDEN,
                sortOrder: 0,
                publicVariants: [
                  {
                    variantName: "original_safe",
                    publicUrl: `https://media.vayada.com/${FORBIDDEN}.webp`,
                  },
                ],
              },
            ]),
            room(2, "Garden Villa", []),
            room(3, "Beach Villa", []),
          ];
          return {
            contractVersion: "pms-room-publication.v1",
            propertyId,
            status: "blocked",
            rooms,
            blockers: [
              {
                code: "room_media_unavailable",
                product: "pms",
                ownerDomain: "pms",
                owningStepId: "rooms",
                affectedEntity: { entityType: "room_type", entityId: rooms[2]!.roomTypeId },
                message: "Review this room's photos before publishing.",
                kind: "user_fixable",
                sourceRevision: rooms[2]!.sourceRevision,
              },
            ],
            sourceRevision: JSON.stringify(rooms.map((r) => [r.roomTypeId, r.sourceRevision])),
          };
        },
      },
      mediaCommandPort: {},
      amenitiesCommandPort: {},
    },
  }) as unknown as Partial<AppOptions>;

export const ACTION_FIXTURES: readonly ActionFixture[] = [
  {
    action: "properties_list@1",
    appOptions: () => ({
      sharedHotelSetupStatusRepository: {
        async getHotelSetupStatus({ propertyIds }: { propertyIds: string[] }) {
          return {
            hotelGroupDisplayName: FORBIDDEN,
            hotelGroupWebsiteUrl: FORBIDDEN,
            properties: propertyIds.map((propertyId) => ({
              propertyId,
              publicId: `${FORBIDDEN}-${propertyId}`,
              // P2 is still in setup without a name: the action must still answer.
              displayName: propertyId === WORLD.P2 ? null : `Hotel ${propertyId.slice(-1)}`,
              locationSummary: "Munich, DE",
              taskFacts: { shared_identity },
            })),
          };
        },
      } as unknown as AppOptions["sharedHotelSetupStatusRepository"],
      hotelSetupTrackCommandRepository: {
        async getTrackStatus() {
          return { trackRevision: 1, selectedTracks: ["hotel_operations"], tracks: [] };
        },
        async updateTracks() {
          throw new Error("not used");
        },
        async close() {},
      } as unknown as AppOptions["hotelSetupTrackCommandRepository"],
    }),
    input: () => ({}),
    propertyIdsIn: (data) =>
      (
        data as { propertySelection: { availableProperties: { propertyId: string }[] } }
      ).propertySelection.availableProperties.map((p) => p.propertyId),
  },
  {
    action: "rooms_list@1",
    appOptions: () => ({ pmsOperationsRepository }),
    input: (propertyId) => ({ propertyId }),
  },
  {
    action: "room_types_list@1",
    appOptions: () => ({ pmsOperationsRepository }),
    input: (propertyId) => ({ propertyId }),
  },
  {
    action: "calendar_days@1",
    appOptions: () => ({ pmsOperationsRepository }),
    input: (propertyId) => ({ propertyId, from: "2026-12-01", to: "2026-12-07" }),
  },
  {
    action: "bookings_search@2",
    appOptions: () => ({ pmsOperationsRepository }),
    // Only declared arguments (ids, dates, enums), so the log tests see every field kept.
    input: (propertyId) => ({
      propertyId,
      arrivalFrom: "2026-12-01",
      arrivalTo: "2026-12-31",
      status: "confirmed",
    }),
  },
  {
    action: "bookings_get@2",
    appOptions: () => ({ pmsOperationsRepository }),
    input: (propertyId) => ({ propertyId, guestBookingId: GUEST_BOOKING }),
  },
  {
    action: "channel_alerts_list@1",
    appOptions: () => ({
      pmsChannexManagement: {
        repository: {
          async getChannelManagerView(propertyId: string) {
            return channelManagerView(propertyId);
          },
        },
        capabilityModes: {},
      } as unknown as AppOptions["pmsChannexManagement"],
    }),
    input: (propertyId) => ({ propertyId }),
  },
  // VAY-2527: the Inbox reads. Every guest field is planted: it leaves only with the owner's
  // opt-in (inboxThreads.test.ts), never without it.
  {
    action: "inbox_threads_list@1",
    appOptions: () => ({ pmsOperationsRepository, pmsInboxReadPort: inboxReadPort }),
    input: (propertyId) => ({ propertyId, attentionState: "needs_attention" }),
  },
  {
    action: "inbox_thread_get@1",
    appOptions: () => ({
      pmsOperationsRepository,
      pmsInboxReadPort: inboxReadPort,
      pmsInboxReplyDraftPort: inboxDraftPort,
    }),
    input: (propertyId) => ({ propertyId, threadId: INBOX_THREAD }),
  },
  // VAY-2527: guest reviews. The reviewer's name and the review's text leave only with the
  // owner's opt-ins (reviews.test.ts); the draft's text, its person and a submission's text never.
  {
    action: "reviews_list@1",
    appOptions: () => ({ pmsOperationsRepository, pmsReviewRepository: reviewRepository }),
    input: (propertyId) => ({ propertyId }),
  },
  {
    action: "review_get@1",
    appOptions: () => ({ pmsOperationsRepository, pmsReviewRepository: reviewRepository }),
    input: (propertyId) => ({ propertyId, reviewId: REVIEW_ID }),
  },
  // VAY-2509: the internal reads (never offered; run inside combined actions) ...
  { action: "pricing_rules_read@1", appOptions: combined, input: (propertyId) => ({ propertyId }) },
  {
    action: "rates_not_selling_read@1",
    appOptions: combined,
    input: (propertyId) => ({ propertyId }),
  },
  { action: "inbox_unread_read@1", appOptions: combined, input: (propertyId) => ({ propertyId }) },
  {
    action: "booking_stats_read@1",
    appOptions: combined,
    input: (propertyId) => ({
      propertyId,
      periodStart: "2026-12-01",
      periodEnd: "2026-12-31",
      previousPeriodStart: "2025-12-01",
      previousPeriodEnd: "2025-12-31",
    }),
  },
  {
    action: "booking_sources_read@1",
    appOptions: combined,
    input: (propertyId) => ({ propertyId, periodStart: "2026-12-01", periodEnd: "2026-12-31" }),
  },
  // ... and the combined actions, with every right their parts need.
  {
    action: "pricing_get@1",
    appOptions: combined,
    input: (propertyId) => ({ propertyId, from: "2026-12-01", to: "2026-12-31" }),
  },
  {
    action: "briefing_today@1",
    appOptions: combined,
    input: (propertyId) => ({ propertyId, date: "2026-12-14" }),
    alsoNeeds: ["pms.inbox.read", "pms.channel_manager.read"],
  },
  {
    action: "why_not_bookable@1",
    appOptions: combined,
    input: (propertyId) => ({ propertyId, from: "2026-12-01", to: "2026-12-07" }),
    alsoNeeds: ["pms.rooms_rates.read"],
  },
  // VAY-2724: what a new hotel's setup still needs, and the review it reads.
  {
    action: "booking_publication_review_read@1",
    appOptions: publicationReview,
    input: (propertyId) => ({ propertyId }),
  },
  {
    action: "hotel_photos_read@1",
    appOptions: () =>
      hotelPhotos({
        coverMediaObjectId: PHOTO,
        galleryMediaObjectIds: [PHOTO.replace("f1", "f2")],
      }),
    input: (propertyId) => ({ propertyId }),
    alsoNeeds: ["booking.settings.manage"],
  },
  {
    action: "room_photos_read@1",
    appOptions: roomPhotos,
    input: (propertyId) => ({ propertyId }),
  },
  {
    action: "setup_status_get@2",
    appOptions: () => ({
      ...publicationReview(),
      ...hotelPhotos({ coverMediaObjectId: null, galleryMediaObjectIds: [] }),
      ...roomPhotos(),
    }),
    input: (propertyId) => ({ propertyId }),
    alsoNeeds: ["hotel_catalog.setup.manage", "pms.rooms_rates.read"],
  },
  {
    action: "performance_compare@1",
    appOptions: combined,
    input: (propertyId) => ({ propertyId, from: "2026-12-01", to: "2026-12-31" }),
    alsoNeeds: ["pms.calendar.read"],
  },
];

export { WORLD };
