// The card's reads (VAY-2524) through the app's real read routes and auth, on fake storage: what
// each route answers today is what the card reader parses, as the person who answers, with their
// own rights and property scope.
import { createFakeVerifier, type PermissionKey } from "@vayada/backend-auth";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";

import { buildApp } from "../../app.js";
import type { PmsInboxReadPort } from "../../domains/pmsInbox.js";
import type { PmsOperationsReadRepository } from "../../domains/pmsOperationsReadModel.js";
import { parseManualBookingPreviewCommand } from "../../routes/pmsManualBookingPreview.js";
import type { BookingPublicationRoutesOptions } from "../../routes/bookingPublication.js";
import type { PmsReview, PmsReviewRepository } from "../../routes/pmsReviews.js";
import { WORLD, worldAuthorization } from "../actions/actionTestWorld.fixtures.js";
import { pricesBasis } from "../actions/pricesChange.fixtures.js";
import { createCardReader } from "./cardReader.js";
import { CardReadError } from "./changeCard.js";

const { OWNER, MEMBER, P1, P2 } = WORLD;
const DELUXE = "eeeeeeee-0000-4000-8000-000000000001";
const SUITE = "eeeeeeee-0000-4000-8000-000000000002";
const R12 = "ffffffff-0000-4000-8000-000000000012";
const BLOCK = "abababab-0000-4000-8000-000000000001";
const THREAD = "acacacac-0000-4000-8000-000000000001";
const BOOKING = "adadadad-0000-4000-8000-000000000001";
const ASSIGNMENT = "afafafaf-0000-4000-8000-000000000001";
const READS: PermissionKey[] = [
  "pms.room_status.read",
  "pms.rooms_rates.read",
  "pms.calendar.read",
  "pms.operations.read",
  "pms.inbox.read",
  "pms.reservation.read",
  "pms.settings.read",
];

const repository = {
  async listRoomsByPropertyId() {
    return {
      items: [
        {
          roomId: R12,
          roomTypeId: DELUXE,
          roomNumber: "12",
          floor: "1",
          status: "available",
          sortOrder: 1,
          // The read model adds the room type's rooms revision to every room's metadata.
          metadata: { roomUnitsRevision: 7 },
        },
      ],
    };
  },
  async listRoomTypesByPropertyId() {
    return {
      items: [
        {
          roomTypeId: DELUXE,
          name: "Deluxe Double",
          // A manual booking prices only an active published pricing-v2 plan.
          ratePlans: [
            {
              ratePlanId: "flex",
              name: " Flexible ",
              active: true,
              pricingContractVersion: "pricing.v2",
            },
            { ratePlanId: "legacy", name: "Old rate", active: true, pricingContractVersion: null },
            { ratePlanId: "off", name: "Off", active: false, pricingContractVersion: "pricing.v2" },
          ],
        },
      ],
    };
  },
  async listLinkedInventoryGroupsByPropertyId() {
    return {
      items: [{ groupId: "g1", name: "Shared", revision: 1, memberRoomTypeIds: [DELUXE, SUITE] }],
    };
  },
  async listRoomBlocksByPropertyId() {
    return {
      items: [
        {
          blockId: BLOCK,
          version: "3",
          roomTypeId: DELUXE,
          roomId: R12,
          startsOn: "2026-12-12",
          endsOn: "2026-12-14",
          blockedCount: 1,
          reason: "staff text",
          status: "active",
        },
      ],
    };
  },
  async findReservationByGuestBookingId(_propertyId: string, guestBookingId: string) {
    if (guestBookingId !== BOOKING) return null;
    return {
      guestBookingId,
      bookingReference: "VAY-1042",
      status: "confirmed",
      source: "pms",
      pricing: {
        amountStatus: "recorded",
        totalAmount: { amountDecimal: "3090000.00", currency: "IDR" },
        balanceAmount: { amountDecimal: "1545000.00", currency: "IDR" },
      },
      payment: { method: "card", expectedMethod: "card", status: "partially_paid" },
      // VAY-2532 D1: a request's deadline and room (no card held: this stay is confirmed).
      hostResponseDeadlineAt: null,
      bookedOffer: {
        roomTypeId: "b1b1b1b1-0000-4000-8000-000000000001",
        roomName: "Deluxe Double",
      },
      stay: { checkIn: "2026-12-12", checkOut: "2026-12-15", adults: 2, children: 0 },
      primaryGuest: {
        displayName: "Anna Keller",
        email: "anna@example.test",
        phone: null,
        countryCode: null,
        specialRequests: null,
        countryCodeRaw: null,
        countryCodeReviewRequired: false,
      },
      addOns: [
        {
          selectionId: "a0a0a0a0-0000-4000-8000-000000000001",
          addonId: "a1a1a1a1-0000-4000-8000-000000000001",
          name: "Breakfast",
          quantity: 2,
          serviceDates: ["2026-12-13"],
        },
      ],
      assignments: [
        {
          assignmentId: ASSIGNMENT,
          roomTypeId: DELUXE,
          ratePlanId: null,
          roomId: R12,
          roomNumber: "12",
          position: 1,
          assignmentStatus: "assigned",
          channel: "direct",
          assignedAt: "2026-12-01T09:00:00.000Z",
          version: "2026-12-02T10:00:00.123Z",
          stay: { checkIn: "2026-12-12", checkOut: "2026-12-14", adults: 2, children: 0 },
          bookedCancellation: {
            kind: "flexible",
            terms: {
              type: "free_until_days_before_arrival",
              freeCancellationDeadlineDays: 7,
              afterDeadlinePenalty: "full_booking_amount",
              noShowPenalty: "full_booking_amount",
              flexibleCancellationType: "partial_refund",
              partialRefundTiers: [
                { minDaysBeforeCheckIn: 7, refundPercent: 100 },
                { minDaysBeforeCheckIn: 3, refundPercent: 50 },
              ],
            },
          },
        },
        // A line read before the version was in the answer (and its terms were).
        {
          assignmentId: "afafafaf-0000-4000-8000-000000000002",
          roomTypeId: DELUXE,
          ratePlanId: null,
          roomId: null,
          roomNumber: null,
          position: 2,
          assignmentStatus: "pending",
          channel: "direct",
          assignedAt: null,
        },
      ],
      checkin: { completedAt: null, pendingFlags: [] },
      checkout: { completedAt: null, pendingFlags: [] },
      privateNoteCount: 0,
      additionalGuestCount: 0,
    };
  },
} as unknown as PmsOperationsReadRepository;

const inbox = {
  async getThread({ propertyId, threadId }: { propertyId: string; threadId: string }) {
    if (threadId !== THREAD) return { ok: false, error: { code: "thread_not_found" } };
    return {
      ok: true,
      value: {
        propertyId,
        thread: {
          id: threadId,
          version: 4,
          attentionState: "needs_attention",
          followUpAt: null,
          assignedTo: null,
          channel: "ota",
          providerChannel: "airbnb",
          guest: { displayName: "Anna Keller" },
          conversationContext: { state: "unlinked" },
          unreadCount: 1,
          activityAt: "2026-12-09T08:00:00.000Z",
          lastMessage: {
            preview: null,
            at: "2026-12-09T08:00:00.000Z",
            hasAttachments: false,
            direction: "inbound",
            undelivered: false,
          },
          replyDraftWaiting: false,
          // VAY-2532: whether the Inbox can answer it now (absent: not read).
          replyRoute: replyRouteState ? { state: replyRouteState } : { kind: "none" },
        },
        availableProviderActions: [],
        timeline: [],
        previousCursor: null,
      },
    };
  },
} as unknown as PmsInboxReadPort;

/** VAY-2532: one review with no response, one answered, one being sent, one that failed. */
const reviewRow = (id: string, extra: Partial<PmsReview> = {}): PmsReview => ({
  reviewId: id,
  channel: "booking.com",
  guestDisplayName: "Anna Keller",
  rating: "9.0",
  body: "Lovely room.",
  replyBody: null,
  hasReply: false,
  reviewedAt: "2026-12-05T08:00:00.000Z",
  updatedAt: "2026-12-05T08:00:00.000Z",
  replySubmission: null,
  ...extra,
});
const REVIEWS: Record<string, PmsReview> = {
  "r-open": reviewRow("r-open"),
  "r-replied": reviewRow("r-replied", { replyBody: "Thank you.", hasReply: true }),
  "r-sending": reviewRow("r-sending", { replySubmission: { state: "uncertain" } }),
  "r-failed": reviewRow("r-failed", { replySubmission: { state: "failed" } }),
};
const reviews = {
  async list() {
    return { items: [], total: 0 };
  },
  async get(_context: unknown, _propertyId: string, reviewId: string) {
    return REVIEWS[reviewId] ?? null;
  },
} as unknown as PmsReviewRepository;

const session = (user: string) => ({
  workosUserId: `wos_${user}`,
  workosOrgId: "org_wos_a",
  sessionId: `session_${user}`,
  expiresAt: Math.floor(Date.now() / 1000) + 3600,
});

/** What the bulk price change read answers for P1 (VAY-2526); P2 has nothing published. */
let basisAnswer: unknown = null;
/** VAY-2532 F: the booking page's publication, as the test sets it. */
const LIVE_REVISION = "f0f0f0f0-0000-4000-8000-000000000001";
const PUBLICATION = "f1f1f1f1-0000-4000-8000-000000000001";
type PublicationOperation = Awaited<
  ReturnType<BookingPublicationRoutesOptions["repository"]["getPublicationStatus"]>
>;
let latestPublication: PublicationOperation = null;
/** The setup's checks can't run (the review answers a provider failure). */
let checksDown = false;
const publicationOf = (
  status: "pending" | "succeeded" | "failed",
  result: string | null = null,
): PublicationOperation => ({
  operationId: PUBLICATION,
  propertyId: WORLD.P1,
  status,
  expectedActiveContentRevisionId: null,
  resultContentRevisionId: result,
  failureCode: status === "failed" ? "source_content_changed" : null,
  requestedAt: "2026-12-09T14:02:10.000Z",
  updatedAt: "2026-12-09T14:02:40.000Z",
  completedAt: status === "pending" ? null : "2026-12-09T14:02:40.000Z",
});
const bookingPublication = (): BookingPublicationRoutesOptions => ({
  propertyAccessRepository: worldAuthorization([]).auth.propertyAccessRepository,
  publicSiteServesPublications: true,
  readinessProvider: {
    async getBookingReadiness({ propertyId }) {
      if (checksDown) throw new Error("readiness down");
      return {
        outcome: "evaluated",
        contractVersion: "onboarding-product-readiness.v1",
        propertyId,
        product: "booking",
        status: "ready",
        sourceManifest: {},
        groups: [],
        evaluatedAt: "2026-12-09T14:02:00.000Z",
        sourceManifestHash: `sha256:${"a".repeat(64)}`,
        readinessHash: `sha256:${"b".repeat(64)}`,
      } as unknown as Awaited<
        ReturnType<BookingPublicationRoutesOptions["readinessProvider"]["getBookingReadiness"]>
      >;
    },
  },
  repository: {
    async requestPublication() {
      throw new Error("a card never publishes");
    },
    async getPublicationStatus(input) {
      return input.operationId === PUBLICATION ? latestPublication : null;
    },
    async getPublicationReview(input) {
      return {
        propertyId: input.propertyId,
        activeContentRevisionId: latestPublication?.status === "succeeded" ? LIVE_REVISION : null,
        publishedUrl: null,
        latestOperation: latestPublication,
        recoveredOperation: null,
      };
    },
  },
});
/** VAY-2532: whether a reply draft waits in the conversation, and the reply route's state. */
let draftWaits = false;
let replyRouteState: string | null = null;

/** VAY-2532 E: each booking's latest date change request. */
const changeRequests: Record<string, unknown> = {
  "b-asked": {
    id: "aeaeaeae-0000-4000-8000-000000000001",
    bookingId: "b-asked",
    status: "pending",
    oldCheckIn: "2026-12-12",
    oldCheckOut: "2026-12-15",
    requestedCheckIn: "2026-12-13",
    requestedCheckOut: "2026-12-16",
    oldAddonIds: ["breakfast"],
    requestedAddonIds: [],
    requestedAddonNames: [],
    oldTotal: 1030000,
    newTotal: 1545000,
    priceDifference: 515000,
    currency: "IDR",
    declineReason: null,
  },
  "b-airbnb": {
    id: "aeaeaeae-0000-4000-8000-000000000002",
    status: "pending",
    providerRequest: { state: "pending" },
    requestedCheckIn: "2026-12-13",
    requestedCheckOut: "2026-12-16",
    oldAddonIds: [],
    requestedAddonIds: [],
    requestedAddonNames: [],
    priceDifference: 0,
    currency: "EUR",
  },
};

/** VAY-2532 D2: the person's stored booking action previews, and who asked for one. */
const PREVIEW_BOOKING = "adadadad-0000-4000-8000-0000000000d2";
const PREVIEW = "a0a0a0a0-0000-4000-8000-000000000001";
const CANCEL_PREVIEW = "a0a0a0a0-0000-4000-8000-0000000000c1";
const previewScopes: unknown[] = [];
const hostActions = {
  async findPreview(scope: { propertyId: string }, previewId: string) {
    previewScopes.push(scope);
    if (previewId === CANCEL_PREVIEW && scope.propertyId === P1) {
      return {
        previewId,
        expiresAt: "2026-12-09T10:10:00.000Z",
        request: {
          action: "cancel",
          reason: "Flight cancelled",
          cancellationKind: "guest_request",
        },
        impact: {
          action: "cancel",
          payment: "card_refund",
          inventory: "release",
          checkIn: "2026-12-11",
          checkOut: "2026-12-13",
          totalAmount: "1030000.00",
          newTotalAmount: "1030000.00",
          currency: "IDR",
          cancellationPolicy: null,
          cardRefund: { paidMinor: "103000000", refundMinor: "51500000", currency: "IDR" },
          cancellationOutcome: {
            daysBeforeCheckIn: 3,
            totalMinor: "103000000",
            refundMinor: "51500000",
            retainedMinor: "51500000",
            rooms: [],
          },
        },
      };
    }
    return previewId === PREVIEW && scope.propertyId === P1
      ? {
          previewId,
          expiresAt: "2026-12-09T10:10:00.000Z",
          request: { action: "reject", reason: "Room closed", guestMessage: "We are sorry." },
          impact: {
            action: "reject",
            payment: "authorization_void",
            inventory: "release",
            checkIn: "2026-12-12",
            checkOut: "2026-12-15",
            totalAmount: "1545000.00",
            newTotalAmount: "1545000.00",
            currency: "IDR",
            cancellationPolicy: {
              type: "flexible",
              previousDeadline: "2026-12-05",
              newDeadline: "2026-12-05",
              timezone: "Asia/Makassar",
            },
          },
        }
      : null;
  },
  async close() {},
} as unknown as NonNullable<Parameters<typeof buildApp>[0]>["bookingHostActions"];

let app: ReturnType<typeof buildApp> | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
  basisAnswer = null;
  draftWaits = false;
  replyRouteState = null;
});

async function readerAs(user: string, permissions: PermissionKey[] = READS) {
  const world = worldAuthorization(permissions);
  app = buildApp({
    logger: false,
    pmsOperationsRepository: repository,
    pmsInboxReadPort: inbox,
    pmsInboxReplyDraftPort: {
      async find(_propertyId: string, threadId: string) {
        return draftWaits
          ? { id: "cdcdcdcd-0000-4000-8000-0000000000d1", threadId, text: "Draft" }
          : null;
      },
    } as unknown as NonNullable<Parameters<typeof buildApp>[0]>["pmsInboxReplyDraftPort"],
    pmsReviewRepository: reviews,
    bookingHostActions: hostActions,
    bookingPublication: bookingPublication(),
    bookingChangeRequestRepository: {
      findLatestChangeRequest: async (_propertyId: string, bookingId: string) =>
        changeRequests[bookingId] ?? null,
      acceptChangeRequest: async () => ({}),
      declineChangeRequest: async () => ({}),
      // VAY-2532 E3/E4: the booking's extras requests.
      findExtrasRequests: async (_propertyId: string, bookingId: string) =>
        bookingId === "b-asked"
          ? [
              {
                id: "aeaeaeae-0000-4000-8000-0000000000e1",
                status: "pending",
                items: [
                  {
                    addonId: "transfer",
                    name: "Airport transfer",
                    pricingModel: "per_stay",
                    unitMinor: "35000000",
                    amountMinor: "35000000",
                    currency: "IDR",
                    guests: 2,
                    nights: 3,
                  },
                ],
                totalMinor: "35000000",
                currency: "IDR",
                createdAt: "2026-12-01T09:00:00.000Z",
                decidedAt: null,
                note: null,
              },
            ]
          : [],
      decideExtrasRequest: async () => ({}),
    },
    pmsRoomAssignmentSettings: {
      async find() {
        return { autoRearrangeEnabled: true };
      },
    } as unknown as NonNullable<Parameters<typeof buildApp>[0]>["pmsRoomAssignmentSettings"],
    replacementPricing: {
      commands: () => ({
        bulkChangeBasis: async (propertyId: string) => (propertyId === P1 ? basisAnswer : null),
      }),
    } as unknown as NonNullable<Parameters<typeof buildApp>[0]>["replacementPricing"],
    auth: {
      ...world.auth,
      verifier: createFakeVerifier(new Map([[user, session(user)]])),
    },
  });
  await app.ready();
  return createCardReader(app, `Bearer ${user}`);
}

describe("the card's reads, as the person (VAY-2524)", () => {
  it("reads the booking page's publication and one publication's status (VAY-2532 F)", async () => {
    const permissions: PermissionKey[] = [...READS, "booking.settings.manage"];
    latestPublication = null;
    let reader = await readerAs(OWNER, permissions);
    // Never published: the setup's checks are what a Publish binds to.
    // The name comes from the setup status, when this app mounts it; the card falls back without it.
    const { propertyName, ...first } = await reader.bookingPublication!(P1);
    expect(propertyName === null || typeof propertyName === "string").toBe(true);
    expect(first).toEqual({
      activeContentRevisionId: null,
      liveSince: null,
      inProgress: false,
      readiness: {
        ready: true,
        evaluatedAt: "2026-12-09T14:02:00.000Z",
        sourceManifestHash: `sha256:${"a".repeat(64)}`,
        readinessHash: `sha256:${"b".repeat(64)}`,
      },
    });
    // Live since its latest publication, the one that made the live version.
    latestPublication = publicationOf("succeeded", LIVE_REVISION);
    reader = await readerAs(OWNER, permissions);
    expect(await reader.bookingPublication!(P1)).toMatchObject({
      activeContentRevisionId: LIVE_REVISION,
      liveSince: "2026-12-09T14:02:40.000Z",
      inProgress: false,
    });
    expect(await reader.publicationOperation!(P1, PUBLICATION)).toEqual({
      status: "succeeded",
      completedAt: "2026-12-09T14:02:40.000Z",
      failureCode: null,
    });
    // A newer publication that didn't make the live version: no time for it.
    latestPublication = publicationOf("succeeded", "ffffffff-0000-4000-8000-000000000009");
    reader = await readerAs(OWNER, permissions);
    expect((await reader.bookingPublication!(P1)).liveSince).toBeNull();
    // One running now.
    latestPublication = publicationOf("pending");
    reader = await readerAs(OWNER, permissions);
    expect(await reader.bookingPublication!(P1)).toMatchObject({ inProgress: true });
    expect(await reader.publicationOperation!(P1, PUBLICATION)).toEqual({
      status: "pending",
      completedAt: null,
      failureCode: null,
    });
    // Another publication id: not this property's.
    expect(
      await reader.publicationOperation!(P1, "ffffffff-0000-4000-8000-000000000001"),
    ).toBeNull();
    // An unknown publication is still open, as the repository treats it.
    latestPublication = { ...publicationOf("pending"), status: "unknown" } as PublicationOperation;
    reader = await readerAs(OWNER, permissions);
    expect(await reader.bookingPublication!(P1)).toMatchObject({ inProgress: true });
    // The setup can't be checked now: the card can't be shown, it isn't "changed".
    latestPublication = null;
    checksDown = true;
    reader = await readerAs(OWNER, permissions);
    await expect(reader.bookingPublication!(P1)).rejects.toMatchObject({ reason: "unavailable" });
    checksDown = false;
    // Without the right to publish: not allowed.
    reader = await readerAs(OWNER);
    await expect(reader.bookingPublication!(P1)).rejects.toMatchObject({ reason: "not_allowed" });
  });

  it("reads rooms, room types, linked room types, blocks, a conversation and a booking", async () => {
    const reader = await readerAs(OWNER);
    expect(await reader.rooms(P1)).toEqual([
      {
        roomId: R12,
        roomTypeId: DELUXE,
        roomNumber: "12",
        status: "available",
        roomUnitsRevision: 7,
      },
    ]);
    expect(await reader.roomTypeNames(P1)).toEqual(new Map([[DELUXE, "Deluxe Double"]]));
    expect(await reader.linkedRoomTypeIds(P1, DELUXE.toUpperCase())).toEqual([SUITE]);
    expect(await reader.roomBlock(P1, BLOCK)).toMatchObject({
      version: "3",
      roomId: R12,
      startsOn: "2026-12-12",
      endsOn: "2026-12-14",
      status: "active",
    });
    expect(await reader.roomBlock(P1, "abababab-0000-4000-8000-000000000099")).toBeNull();
    expect(await reader.thread(P1, THREAD)).toEqual({
      version: 4,
      guestName: "Anna Keller",
      channel: "ota",
      providerChannel: "airbnb",
      lastMessageAt: "2026-12-09T08:00:00.000Z",
      draftWaiting: false,
    });
    // VAY-2532: a message from an AI app never goes past a draft that waits, and goes out only
    // while the Inbox can answer. (A reader keeps what it read, so a new one reads again.)
    draftWaits = true;
    replyRouteState = "held";
    const again = createCardReader(app!, `Bearer ${OWNER}`);
    expect(await again.thread(P1, THREAD)).toMatchObject({
      draftWaiting: true,
      replyReady: false,
    });
    expect(await reader.booking(P1, BOOKING)).toEqual({
      guestName: "Anna Keller",
      guestEmail: null,
      guestEmailHidden: true,
      reference: "VAY-1042",
      status: "confirmed",
      checkIn: "2026-12-12",
      checkOut: "2026-12-15",
      rooms: [
        {
          assignmentId: ASSIGNMENT,
          roomTypeId: DELUXE,
          roomId: R12,
          roomNumber: "12",
          status: "assigned",
          version: "2026-12-02T10:00:00.123Z",
          stay: { checkIn: "2026-12-12", checkOut: "2026-12-14" },
          terms: {
            kind: "partial",
            tiers: [
              { days: 7, percent: 100 },
              { days: 3, percent: 50 },
            ],
          },
        },
        {
          assignmentId: "afafafaf-0000-4000-8000-000000000002",
          roomTypeId: DELUXE,
          roomId: null,
          roomNumber: null,
          status: "pending",
          version: null,
          stay: null,
          terms: null,
        },
      ],
      addOns: [
        {
          selectionId: "a0a0a0a0-0000-4000-8000-000000000001",
          addonId: "a1a1a1a1-0000-4000-8000-000000000001",
          name: "Breakfast",
        },
      ],
      // VAY-2532 B2: the amounts and payment a mark-paid card shows.
      payment: {
        total: { amountDecimal: "3090000.00", currency: "IDR" },
        balance: { amountDecimal: "1545000.00", currency: "IDR" },
        method: "card",
        status: "partially_paid",
        amountUnverified: false,
        awaitingConfirmation: false,
        // VAY-2532 D1: a request's deadline and the card held for it.
        deadline: null,
        cardHold: null,
      },
      roomName: "Deluxe Double",
      guestHasEmail: true,
    });
    // Gone: the card closes the question as "changed".
    expect(await reader.booking(P1, "adadadad-0000-4000-8000-000000000099")).toBeNull();
  });

  it("reads only what the person may read", async () => {
    // The member may use P1 only.
    const member = await readerAs(MEMBER);
    await expect(member.rooms(P2)).rejects.toThrow(CardReadError);
    await expect(member.rooms(P2)).rejects.toMatchObject({ reason: "not_allowed" });
    await app!.close();
    app = undefined;
    // The rooms open with Room status read or, since VAY-2618, Calendar read (the Calendar's rows).
    const withoutRooms = await readerAs(
      OWNER,
      READS.filter((key) => key !== "pms.room_status.read" && key !== "pms.calendar.read"),
    );
    await expect(withoutRooms.rooms(P1)).rejects.toMatchObject({ reason: "not_allowed" });
    await app!.close();
    app = undefined;
    const calendarOnly = await readerAs(
      OWNER,
      READS.filter((key) => key !== "pms.room_status.read"),
    );
    expect((await calendarOnly.rooms(P1)).length).toBeGreaterThan(0);
  });

  it("reads a booking's rate plan name and the Auto-rearrange setting (VAY-2525)", async () => {
    const reader = await readerAs(OWNER);
    expect(await reader.ratePlanName!(P1, DELUXE.toUpperCase(), "flex")).toBe("Flexible");
    // Ids are exact; an old or inactive plan is not a manual booking's.
    for (const plan of ["FLEX", "legacy", "off", "none"]) {
      expect(await reader.ratePlanName!(P1, DELUXE, plan), plan).toBeNull();
    }
    expect(await reader.ratePlanName!(P1, SUITE, "flex")).toBeNull();
    expect(await reader.autoRearrange!(P1)).toBe(true);
    await app!.close();
    app = undefined;
    // Only owners and operators read the hotel's settings: the card then says "If ... is on".
    const withoutSettings = await readerAs(
      OWNER,
      READS.filter((key) => key !== "pms.settings.read"),
    );
    await expect(withoutSettings.autoRearrange!(P1)).rejects.toMatchObject({
      reason: "not_allowed",
    });
  });

  it("reads the published prices a bulk price change is planned from (VAY-2526)", async () => {
    basisAnswer = pricesBasis(P1);
    const reader = await readerAs(OWNER);
    expect(await reader.pricesChangeBasis!(P1)).toEqual(pricesBasis(P1));
    // Nothing published.
    expect(await reader.pricesChangeBasis!(P2)).toBeNull();
    basisAnswer = { ...pricesBasis(P1), revision: "7" };
    await expect(reader.pricesChangeBasis!(P1.toUpperCase())).rejects.toMatchObject({
      reason: "unavailable",
    });
    await app!.close();
    app = undefined;
    const member = await readerAs(MEMBER);
    await expect(member.pricesChangeBasis!(P2)).rejects.toMatchObject({ reason: "not_allowed" });
  });

  it("prices a booking with the booking form's own preview, as the person (VAY-2525)", async () => {
    const stay = {
      roomId: R12,
      checkIn: "2026-12-12",
      checkOut: "2026-12-14",
      adults: 2,
      ratePlanId: "flex",
    };
    const asked: { url: string; authorization?: string; body: unknown }[] = [];
    let answer: { status: number; body: unknown } = {
      status: 200,
      body: {
        grandTotal: { amountDecimal: "360.00", currency: "EUR" },
        pricingRevision: 3,
        stays: [],
      },
    };
    app = Fastify({ logger: false }) as unknown as ReturnType<typeof buildApp>;
    app.post("/api/pms/properties/:propertyId/manual-bookings/preview", async (request, reply) => {
      asked.push({
        url: request.url,
        authorization: request.headers.authorization,
        body: request.body,
      });
      return reply.status(answer.status).send(answer.body);
    });
    await app.ready();
    const reader = createCardReader(app, `Bearer ${OWNER}`);
    expect(await reader.bookingTotal!(P1, stay)).toEqual({
      amountDecimal: "360.00",
      currency: "EUR",
      pricingRevision: 3,
    });
    expect(asked[0]).toMatchObject({
      url: `/api/pms/properties/${P1}/manual-bookings/preview`,
      authorization: `Bearer ${OWNER}`,
    });
    // What the booking form's preview route takes: one room at the rate plan's price.
    expect(parseManualBookingPreviewCommand(asked[0]!.body)).toMatchObject({
      stays: [{ ...stay, position: 1, children: 0, pricing: { kind: "rate_plan" } }],
      addOns: [],
    });
    // Not bookable as asked: no card. Not the person's: not allowed. Anything else: unavailable.
    for (const status of [400, 404, 409, 422]) {
      answer = { status, body: { code: "room_unavailable" } };
      expect(await reader.bookingTotal!(P1, stay), String(status)).toBeNull();
    }
    for (const [status, reason] of [
      [401, "not_allowed"],
      [403, "not_allowed"],
      [500, "unavailable"],
    ] as const) {
      answer = { status, body: {} };
      await expect(reader.bookingTotal!(P1, stay)).rejects.toMatchObject({ reason });
    }
    answer = { status: 200, body: { grandTotal: null } };
    await expect(reader.bookingTotal!(P1, stay)).rejects.toMatchObject({ reason: "unavailable" });
  });

  // The route hides it as "Hidden until you accept" from a person who may not read contacts.
  it("reads the booking's email only for a person who may read guest contacts (VAY-2532)", async () => {
    const reader = await readerAs(OWNER, [...READS, "pms.guest_contact.read"]);
    expect(await reader.booking(P1, BOOKING)).toMatchObject({
      guestEmail: "anna@example.test",
      guestEmailHidden: false,
    });
  });

  it("reads a review's text, and whether a response is there or on its way (VAY-2532)", async () => {
    const reader = await readerAs(OWNER);
    expect(await reader.review!(P1, "r-open")).toEqual({
      guestName: "Anna Keller",
      channel: "booking.com",
      rating: "9.0",
      reviewedAt: "2026-12-05T08:00:00.000Z",
      body: "Lovely room.",
      answered: false,
    });
    expect((await reader.review!(P1, "r-replied"))?.answered).toBe(true);
    expect((await reader.review!(P1, "r-sending"))?.answered).toBe(true);
    // A response the channel refused leaves the review open.
    expect((await reader.review!(P1, "r-failed"))?.answered).toBe(false);
    expect(await reader.review!(P1, "gone")).toBeNull();
  });

  it("reads a booking's latest change request; none is null (VAY-2532 E)", async () => {
    const reader = await readerAs(OWNER);
    expect(await reader.changeRequest!(P1, "b-asked")).toEqual({
      id: "aeaeaeae-0000-4000-8000-000000000001",
      status: "pending",
      fromChannel: false,
      requestedCheckIn: "2026-12-13",
      requestedCheckOut: "2026-12-16",
      oldAddonIds: ["breakfast"],
      requestedAddonIds: [],
      requestedAddonNames: [],
      priceDifference: 515000,
      currency: "IDR",
    });
    expect((await reader.changeRequest!(P1, "b-airbnb"))?.fromChannel).toBe(true);
    expect(await reader.changeRequest!(P1, "b-none")).toBeNull();
    // VAY-2532 E3/E4: the extras requests, answered or not; none is an empty list.
    expect(await reader.extrasRequests!(P1, "b-asked")).toEqual([
      {
        id: "aeaeaeae-0000-4000-8000-0000000000e1",
        status: "pending",
        extras: [
          {
            name: "Airport transfer",
            pricingModel: "per_stay",
            unitMinor: "35000000",
            currency: "IDR",
            guests: 2,
            nights: 3,
          },
        ],
        totalMinor: "35000000",
        currency: "IDR",
      },
    ]);
    expect(await reader.extrasRequests!(P1, "b-none")).toEqual([]);
    const member = await readerAs(MEMBER);
    await expect(member.changeRequest!(P2, "b-asked")).rejects.toMatchObject({
      reason: "not_allowed",
    });
  });

  it("reads the person's own booking action preview until it expires (VAY-2532 D2)", async () => {
    const reader = await readerAs(OWNER, [...READS, "pms.reservation.update"]);
    expect(await reader.hostActionPreview!(P1, PREVIEW_BOOKING, PREVIEW)).toEqual({
      action: "reject",
      reason: "Room closed",
      guestMessage: "We are sorry.",
      cancellationKind: null,
      payment: "authorization_void",
      inventory: "release",
      currency: "IDR",
      stay: { checkIn: "2026-12-12", checkOut: "2026-12-15" },
      total: { before: "1545000.00", after: "1545000.00" },
      terms: [
        {
          roomName: null,
          roomCount: null,
          type: "flexible",
          before: "2026-12-05",
          after: "2026-12-05",
        },
      ],
      timezone: "Asia/Makassar",
      cardRefund: null,
      cancellationOutcome: null,
      expiresAt: "2026-12-09T10:10:00.000Z",
    });
    // VAY-2560: a cancel at the guest's request, with what goes back and what the terms keep.
    expect(await reader.hostActionPreview!(P1, PREVIEW_BOOKING, CANCEL_PREVIEW)).toEqual({
      action: "cancel",
      reason: "Flight cancelled",
      guestMessage: null,
      cancellationKind: "guest_request",
      payment: "card_refund",
      inventory: "release",
      currency: "IDR",
      stay: { checkIn: "2026-12-11", checkOut: "2026-12-13" },
      total: { before: "1030000.00", after: "1030000.00" },
      terms: null,
      timezone: null,
      cardRefund: { paidMinor: "103000000", refundMinor: "51500000", currency: "IDR" },
      cancellationOutcome: {
        daysBeforeCheckIn: 3,
        totalMinor: "103000000",
        retainedMinor: "51500000",
      },
      expiresAt: "2026-12-09T10:10:00.000Z",
    });
    // Only the person's own preview of this booking.
    expect(previewScopes.at(-1)).toEqual({
      propertyId: P1,
      bookingId: PREVIEW_BOOKING,
      actorUserId: expect.any(String),
    });
    // Expired, someone else's or never made: none.
    expect(
      await reader.hostActionPreview!(P1, PREVIEW_BOOKING, "a0a0a0a0-0000-4000-8000-000000000002"),
    ).toBeNull();
    // A person who may not change reservations can't read one.
    const reading = await readerAs(OWNER);
    await expect(reading.hostActionPreview!(P1, PREVIEW_BOOKING, PREVIEW)).rejects.toMatchObject({
      reason: "not_allowed",
    });
  });

  it("is nobody without the person's token", async () => {
    await readerAs(OWNER);
    const nobody = createCardReader(app!, "Bearer someone-else");
    await expect(nobody.rooms(P1)).rejects.toMatchObject({ reason: "not_allowed" });
  });
});
