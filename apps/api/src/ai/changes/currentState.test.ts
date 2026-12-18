// The versions vayada reads when the AI asks for a change (VAY-2524), through the app's real read
// routes, the default delegation gate and the real auth plugin, as a delegated user of the test
// world, on fake storage: each change to a record that exists gets its record's version from its
// own read route, with the person's rights and the delegation's property scope.
import type { PermissionKey } from "@vayada/backend-auth";
import { afterEach, describe, expect, it } from "vitest";

import { buildApp } from "../../app.js";
import {
  HostActionError,
  type BookingHostActions,
  type HostActionPermissions,
  type HostActionRequest,
  type HostActionScope,
} from "../../domains/bookingHostActions.js";
import type { PmsInboxReadPort } from "../../domains/pmsInbox.js";
import type { PmsOperationsReadRepository } from "../../domains/pmsOperationsReadModel.js";
import type { BookingPublicationRoutesOptions } from "../../routes/bookingPublication.js";
import type { PmsReview, PmsReviewRepository } from "../../routes/pmsReviews.js";
import { WORLD, worldAuthorization, worldContext } from "../actions/actionTestWorld.fixtures.js";
import { pricingSnapshot } from "../actions/combinedFixtures.fixtures.js";
import { HOTEL_IS_LIVE, type ChangeAction } from "../actions/defineChangeAction.js";
import { pricesBasis } from "../actions/pricesChange.fixtures.js";
import { CHANGE_ACTIONS, findChangeAction } from "../actions/registry.js";
import { readCurrentState } from "./currentState.js";

const { OWNER, MEMBER, ORG_A, P1, P2 } = WORLD;
const DELUXE = "eeeeeeee-0000-4000-8000-000000000001";
const R12 = "ffffffff-0000-4000-8000-000000000012";
const BLOCK = "abababab-0000-4000-8000-000000000001";
const RELEASED = "abababab-0000-4000-8000-000000000002";
const THREAD = "acacacac-0000-4000-8000-000000000001";
const OTHER = "abababab-0000-4000-8000-000000000099";
const BOOKING = "adadadad-0000-4000-8000-000000000001";
const LINE = "afafafaf-0000-4000-8000-000000000001";
const ENDED = "afafafaf-0000-4000-8000-000000000002";
const CHECKED_IN = "afafafaf-0000-4000-8000-000000000003";
const IN_HOUSE = "afafafaf-0000-4000-8000-000000000004";
/** A booking that expired unpaid: its room lines are untouched. */
const EXPIRED = "adadadad-0000-4000-8000-000000000002";
/** A booking with one room (SOLO, in `soloStatus`) and one cancelled. */
const ONE_ROOM = "adadadad-0000-4000-8000-000000000003";
const SOLO = "afafafaf-0000-4000-8000-000000000005";
let soloStatus = "assigned";
const READS: PermissionKey[] = [
  "pms.room_status.read",
  "pms.calendar.read",
  "pms.inbox.read",
  "pms.reservation.read",
  "pms.rooms_rates.read",
];

/** A booking's room line as the read model answers it. */
const line = (assignmentId: string, assignmentStatus: string, version?: string) => ({
  assignmentId,
  roomTypeId: DELUXE,
  ratePlanId: null,
  roomId: R12,
  roomNumber: "12",
  position: 1,
  assignmentStatus,
  channel: "direct",
  assignedAt: "2026-12-01T09:00:00.000Z",
  ...(version ? { version } : {}),
});

const block = (blockId: string, status: string) => ({
  blockId,
  version: status === "active" ? "3" : "4",
  roomTypeId: DELUXE,
  roomId: R12,
  startsOn: "2026-12-12",
  endsOn: "2026-12-14",
  blockedCount: 1,
  reason: "staff text",
  status,
});

let broken: "shape" | "throws" | undefined;
const repository = {
  async listRoomsByPropertyId() {
    if (broken === "throws") throw new Error("read model down");
    const room = {
      roomId: R12,
      roomTypeId: DELUXE,
      roomNumber: "12",
      floor: "1",
      status: "available",
      sortOrder: 1,
      // The read model adds the room type's rooms revision to every room's metadata.
      metadata: { roomUnitsRevision: 7 },
    };
    return {
      items: [broken === "shape" ? { ...room, metadata: { roomUnitsRevision: "7" } } : room],
    };
  },
  async listRoomBlocksByPropertyId() {
    return { items: [block(BLOCK, "active"), block(RELEASED, "released")] };
  },
  async findReservationByGuestBookingId(_propertyId: string, guestBookingId: string) {
    if (![BOOKING, EXPIRED, ONE_ROOM].includes(guestBookingId)) return null;
    return {
      guestBookingId,
      bookingReference: "VAY-1042",
      status: guestBookingId === EXPIRED ? "expired" : "confirmed",
      source: "manual",
      stay: { checkIn: "2026-12-12", checkOut: "2026-12-15", adults: 2, children: 0 },
      primaryGuest: {
        displayName: "Anna Keller",
        email: null,
        phone: null,
        countryCode: null,
        specialRequests: null,
      },
      addOns: [],
      assignments:
        guestBookingId === ONE_ROOM
          ? [
              line(SOLO, soloStatus, "2026-12-08T10:00:00.555Z"),
              line(ENDED, "canceled", "2026-12-08T10:00:00.123Z"),
            ]
          : [
              line(LINE, "assigned", "2026-12-08T10:00:00.123Z"),
              line(ENDED, "checked_out", "2026-12-08T10:00:00.123Z"),
              line(CHECKED_IN, "checked_in", "2026-12-08T10:00:00.456Z"),
              line(IN_HOUSE, "in_house", "2026-12-08T10:00:00.789Z"),
              // Read without a version: nothing to compare, so nothing to ask.
              line(OTHER, "assigned"),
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
          replyRoute: { kind: "none" },
        },
        availableProviderActions: [],
        timeline: [],
        previousCursor: null,
      },
    };
  },
} as unknown as PmsInboxReadPort;

/** VAY-2532 card A: a review with no response, one answered, one being sent, one that failed. */
const OPEN_REVIEW = "aeaeaeae-0000-4000-8000-000000000001";
const REPLIED_REVIEW = "aeaeaeae-0000-4000-8000-000000000002";
const SENDING_REVIEW = "aeaeaeae-0000-4000-8000-000000000003";
const ACCEPTED_REVIEW = "aeaeaeae-0000-4000-8000-000000000005";
const FAILED_REVIEW = "aeaeaeae-0000-4000-8000-000000000004";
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
  [OPEN_REVIEW]: reviewRow(OPEN_REVIEW),
  [REPLIED_REVIEW]: reviewRow(REPLIED_REVIEW, { replyBody: "Thank you.", hasReply: true }),
  [SENDING_REVIEW]: reviewRow(SENDING_REVIEW, { replySubmission: { state: "uncertain" } }),
  // The channel took vayada's response; the review doesn't show it yet.
  [ACCEPTED_REVIEW]: reviewRow(ACCEPTED_REVIEW, { replySubmission: { state: "accepted" } }),
  [FAILED_REVIEW]: reviewRow(FAILED_REVIEW, { replySubmission: { state: "failed" } }),
};
const reviews = {
  async list() {
    return { items: [], total: 0 };
  },
  async get(_context: unknown, _propertyId: string, reviewId: string) {
    return REVIEWS[reviewId] ?? null;
  },
} as unknown as PmsReviewRepository;
/** VAY-2532 E: the booking's latest date change request, and the bookings it was read for. */
const CHANGE_REQUEST = "aeaeaeae-0000-4000-8000-000000000001";
let latestChangeRequest: Record<string, unknown> | null = null;
const changeRequestReads: string[][] = [];
const changeRequests = {
  async findLatestChangeRequest(propertyId: string, bookingId: string) {
    changeRequestReads.push([propertyId, bookingId]);
    return latestChangeRequest;
  },
  acceptChangeRequest: async () => ({}),
  declineChangeRequest: async () => ({}),
  // VAY-2532 E3/E4: the booking's extras requests, answered or not.
  async findExtrasRequests() {
    return extrasRequests;
  },
  decideExtrasRequest: async () => ({}),
};
const EXTRAS_REQUEST = "aeaeaeae-0000-4000-8000-000000000002";
let extrasRequests: Record<string, unknown>[] = [];

/** VAY-2532 D2: Preview impact of the booking actions, and what it was asked. */
const PREVIEW = "a0a0a0a0-0000-4000-8000-000000000001";
let previewAnswer: Record<string, unknown> | Error = {};
const previews: {
  scope: HostActionScope;
  request: HostActionRequest;
  permissions?: HostActionPermissions;
}[] = [];
const hostActions = {
  async preview(
    scope: HostActionScope,
    request: HostActionRequest,
    permissions?: HostActionPermissions,
  ) {
    previews.push({ scope, request, ...(permissions ? { permissions } : {}) });
    if (previewAnswer instanceof Error) throw previewAnswer;
    return previewAnswer;
  },
  async close() {},
} as unknown as BookingHostActions;

/** VAY-2532 F: the booking page's publication review and its setup checks, as the test sets them. */
const MANIFEST = `sha256:${"a".repeat(64)}`;
const CHECKS = `sha256:${"b".repeat(64)}`;
let publicationState: {
  readiness: "ready" | "blocked" | "pending" | "fails";
  activeContentRevisionId: string | null;
  publishing: boolean;
} = { readiness: "ready", activeContentRevisionId: null, publishing: false };
const publications: string[] = [];
const bookingPublication = (): BookingPublicationRoutesOptions => ({
  propertyAccessRepository: worldAuthorization([]).auth.propertyAccessRepository,
  publicSiteServesPublications: true,
  readinessProvider: {
    async getBookingReadiness({ propertyId }) {
      if (publicationState.readiness === "fails") throw new Error("readiness down");
      return {
        outcome: "evaluated",
        contractVersion: "onboarding-product-readiness.v1",
        propertyId,
        product: "booking",
        status: publicationState.readiness,
        sourceManifest: {},
        groups: [],
        evaluatedAt: "2026-12-09T14:02:00.000Z",
        sourceManifestHash: MANIFEST,
        readinessHash: CHECKS,
      } as unknown as Awaited<
        ReturnType<BookingPublicationRoutesOptions["readinessProvider"]["getBookingReadiness"]>
      >;
    },
  },
  repository: {
    async requestPublication() {
      throw new Error("asking never publishes");
    },
    async getPublicationStatus() {
      return null;
    },
    async getPublicationReview(input) {
      publications.push(input.propertyId);
      return {
        propertyId: input.propertyId,
        activeContentRevisionId: publicationState.activeContentRevisionId,
        publishedUrl: null,
        recoveredOperation: null,
        latestOperation: publicationState.publishing
          ? {
              operationId: "f1f1f1f1-0000-4000-8000-000000000001",
              propertyId: input.propertyId,
              status: "pending",
              expectedActiveContentRevisionId: null,
              resultContentRevisionId: null,
              failureCode: null,
              requestedAt: "2026-12-09T14:01:00.000Z",
              updatedAt: "2026-12-09T14:01:00.000Z",
              completedAt: null,
            }
          : null,
      };
    },
  },
});

let app: ReturnType<typeof buildApp> | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
  broken = undefined;
});

const change = (key: string): ChangeAction => findChangeAction(key)!;

/** Reads `key`'s versions as `user`'s in-app tool call, with `permissions`. */
async function read(
  key: string,
  input: Record<string, unknown>,
  { user = OWNER, permissions = READS }: { user?: string; permissions?: PermissionKey[] } = {},
) {
  await app?.close();
  // No `delegation` option: the app's own default gate (the registry) is what is tested.
  app = buildApp({
    logger: false,
    pmsOperationsRepository: repository,
    pmsInboxReadPort: inbox,
    pmsReviewRepository: reviews,
    bookingChangeRequestRepository: changeRequests,
    bookingHostActions: hostActions,
    bookingPublication: bookingPublication(),
    // VAY-2725: setup's "Present your hotel" step (read only here).
    hotelCatalogStep1: {
      repository: {
        async getState({ propertyId }: { propertyId: string }) {
          return { readModel: presentHotel(propertyId), presentationAssignments: [] };
        },
        async close() {},
      },
      mediaCommands: {},
    } as unknown as NonNullable<Parameters<typeof buildApp>[0]>["hotelCatalogStep1"],
    replacementPricing: {
      commands: () => ({
        read: async (propertyId: string) => pricingSnapshot(propertyId),
        bulkChangeBasis: async (propertyId: string) =>
          unpublished ? null : pricesBasis(propertyId),
      }),
    } as unknown as NonNullable<Parameters<typeof buildApp>[0]>["replacementPricing"],
    auth: worldAuthorization(permissions).auth,
  });
  const context = await worldContext(user, ORG_A, permissions);
  return readCurrentState(app, context, change(key), input);
}

/** VAY-2725: the step as GET .../steps/present-hotel answers. */
const presentHotel = (propertyId: string) => ({
  contractVersion: "hotel-catalog-step1.v1",
  propertyId,
  displayName: "Villa",
  profileRevision: 4,
  supportedLocales: ["en"],
  profile: {
    locale: "en",
    shortDescription: "A quiet villa above the rice fields, ten minutes from the beach.",
    publicSlug: null,
    amenities: { reviewed: true, keys: ["wifi"] },
    media: { coverMediaObjectId: null, galleryMediaObjectIds: [] },
  },
  baseRevisions: {
    "hotel_catalog.profile": "profile:4",
    "hotel_catalog.media": "profile:4",
    "hotel_catalog.amenities": "profile:4",
  },
});

/** The property has never published prices: the bulk change's read answers 404. */
let unpublished = false;

const status = { propertyId: P1, roomTypeId: DELUXE, roomUnitId: R12 };

describe("the versions vayada reads when the AI asks (VAY-2524)", () => {
  it("binds a booking page publish to the setup and live version vayada checked (VAY-2532 F)", async () => {
    const permissions: PermissionKey[] = [...READS, "booking.settings.manage"];
    const ask = () => read("booking_page_publish@1", { propertyId: P1 }, { permissions });
    publicationState = { readiness: "ready", activeContentRevisionId: null, publishing: false };
    expect(await ask()).toEqual({
      ok: true,
      values: {
        expectedActiveContentRevisionId: null,
        expectedSourceManifestHash: MANIFEST,
        expectedReadinessHash: CHECKS,
      },
    });
    const LIVE = "F0F0F0F0-0000-4000-8000-000000000001";
    publicationState = { ...publicationState, activeContentRevisionId: LIVE };
    expect(await ask()).toMatchObject({
      ok: true,
      values: { expectedActiveContentRevisionId: LIVE.toLowerCase() },
    });
    // Not ready, still checking, can't check, or already publishing: vayada's words, no card.
    for (const [state, message] of [
      [
        { readiness: "blocked" },
        "vayada didn't ask: the booking page isn't ready to publish. Some setup steps are missing; a person can see which in vayada's setup.",
      ],
      [
        { readiness: "pending" },
        "vayada didn't ask: a setup check is still running. Try again in a minute.",
      ],
      [
        { readiness: "fails" },
        "vayada didn't ask: vayada can't check the setup right now. Try again later, or publish in vayada.",
      ],
      [
        { publishing: true },
        "vayada didn't ask: the booking page is being published right now. Try again in a minute.",
      ],
    ] as const) {
      const fresh = {
        readiness: "ready",
        activeContentRevisionId: null,
        publishing: false,
      } as const;
      publicationState = { ...fresh, ...state };
      expect(await ask(), JSON.stringify(state)).toEqual({
        ok: false,
        reason: "refused",
        refusal: { code: "invalid_input", message },
      });
    }
    // Without the right to publish: refused before any read.
    publicationState = { readiness: "ready", activeContentRevisionId: null, publishing: false };
    const before = publications.length;
    expect(await read("booking_page_publish@1", { propertyId: P1 })).toEqual({
      ok: false,
      reason: "not_allowed",
    });
    expect(publications).toHaveLength(before);
  });

  it("reads a new hotel's setup step only while its booking page was never published (VAY-2725)", async () => {
    const permissions: PermissionKey[] = [
      ...READS,
      "hotel_catalog.setup.manage",
      "booking.settings.manage",
    ];
    const ask = (granted = permissions) =>
      read("property_presentation_set@1", { propertyId: P1 }, { permissions: granted });
    publicationState = { readiness: "blocked", activeContentRevisionId: null, publishing: false };
    expect(await ask()).toEqual({
      ok: true,
      values: {
        expectedProfileRevision: 4,
        locale: "en",
        media: { coverMediaObjectId: null, galleryMediaObjectIds: [] },
      },
      // What Undo sets back.
      undoState: {
        shortDescription: "A quiet villa above the rice fields, ten minutes from the beach.",
        amenities: { reviewed: true, keys: ["wifi"] },
      },
    });
    // Live: vayada's no, before the step is read.
    publicationState = {
      ...publicationState,
      activeContentRevisionId: "f0f0f0f0-0000-4000-8000-000000000001",
    };
    expect(await ask()).toEqual({ ok: false, reason: "refused", refusal: HOTEL_IS_LIVE });
    // Without the right to read the publication: not allowed.
    expect(await ask(permissions.filter((key) => key !== "booking.settings.manage"))).toEqual({
      ok: false,
      reason: "not_allowed",
    });
    publicationState = { readiness: "ready", activeContentRevisionId: null, publishing: false };
  });

  it("reads every change to a record that exists from its own read route", async () => {
    expect(
      await read("room_status_set@1", { ...status, changes: { status: "maintenance" } }),
    ).toEqual({
      ok: true,
      values: { expectedRevision: 7 },
      // What Undo sets back (VAY-2559), from the same read.
      undoState: { status: "available" },
    });
    expect(await read("room_block_release@1", { propertyId: P1, blockId: BLOCK })).toEqual({
      ok: true,
      values: { expectedVersion: "3" },
      undoState: { reason: "staff text" },
    });
    for (const key of ["thread_mark_done@1", "thread_reopen@1"]) {
      expect(await read(key, { propertyId: P1, threadId: THREAD }), key).toEqual({
        ok: true,
        values: { expectedThreadVersion: 4 },
        undoState: { attentionState: "needs_attention", followUpAt: null },
      });
    }
    expect(
      await read("booking_room_move@1", {
        propertyId: P1,
        guestBookingId: BOOKING,
        assignmentId: LINE.toUpperCase(),
        roomId: R12,
      }),
    ).toEqual({
      ok: true,
      values: { expectedVersion: "2026-12-08T10:00:00.123Z" },
      // The room the line is in now: where Undo moves it back to (VAY-2559).
      undoState: { roomId: R12 },
    });
    // Check-in takes a booking's one room with its room; check-out it checked in or in the house.
    const solo = { propertyId: P1, guestBookingId: ONE_ROOM, assignmentId: SOLO };
    const version = { ok: true, values: { expectedVersion: "2026-12-08T10:00:00.555Z" } };
    soloStatus = "assigned";
    expect(await read("booking_check_in@1", solo)).toEqual(version);
    for (const status of ["checked_in", "in_house"]) {
      soloStatus = status;
      expect(
        await read("booking_check_out@1", { ...solo, fulfilledAddonSelectionIds: [] }),
        status,
      ).toEqual(version);
    }
    // A booking is new, but its price is read: a newer price publication refuses it.
    expect(
      await read("booking_create@1", {
        propertyId: P1,
        guest: { firstName: "Anna", lastName: "Keller", email: null },
        directSource: "email",
        stays: [
          {
            roomId: R12,
            checkIn: "2026-12-12",
            checkOut: "2026-12-14",
            adults: 2,
            ratePlanId: "flex",
          },
        ],
        payment: { expectedMethod: "pay_at_property" },
      }),
    ).toEqual({ ok: true, values: { expectedPricingRevision: 3 } });
    // A bulk price change keeps the fingerprint and counts of the prices vayada planned from the
    // published ones (VAY-2641).
    expect(
      await read("prices_change@1", {
        propertyId: P1,
        from: "2026-12-20",
        through: "2026-12-20",
        change: { kind: "percent", basisPoints: 1000 },
        rounding: "none",
      }),
    ).toEqual({
      ok: true,
      values: {
        expectedRevision: 7,
        planSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
        priceCount: 4,
        minStayCount: 0,
        chargesStatement: true,
      },
    });
    // ... or says no on what it read: no card.
    expect(
      await read("prices_change@1", {
        propertyId: P1,
        from: "2026-12-20",
        through: "2026-12-21",
        change: { kind: "amount", deltaMinor: "3000" },
        rounding: "none",
      }),
    ).toMatchObject({ ok: false, reason: "refused", refusal: { code: "outside_limits" } });
    // ... and says why when the property has no published prices (its read's 404).
    unpublished = true;
    try {
      expect(
        await read("prices_change@1", {
          propertyId: P1,
          from: "2026-12-20",
          through: "2026-12-21",
          change: { kind: "percent", basisPoints: 1000 },
          rounding: "none",
        }),
      ).toEqual({
        ok: false,
        reason: "refused",
        refusal: { code: "not_found", message: expect.stringContaining("no published prices") },
      });
    } finally {
      unpublished = false;
    }
    // A note is new: nothing to read.
    expect(
      await read("booking_note_add@1", { propertyId: P1, guestBookingId: R12, body: "x" }),
    ).toEqual({ ok: true, values: {} });
    // Every change that has preconditions is covered above or shares its read.
    expect(
      CHANGE_ACTIONS.filter((action) => action.currentState).map((action) => action.key),
    ).toEqual(
      expect.arrayContaining([
        "booking_create@1",
        "booking_room_move@1",
        "prices_change@1",
        "room_block_release@1",
        "room_status_set@1",
        "thread_mark_done@1",
        "review_reply_publish@1",
      ]),
    );
  });

  // VAY-2532 card A: a response is new, so the read only checks the review it is for.
  it("checks that a response's review is there and open, with no versions", async () => {
    const ask = (reviewId: string, permissions = READS) =>
      read(
        "review_reply_publish@1",
        { propertyId: P1, reviewId, text: "Thank you!" },
        { permissions },
      );
    expect(await ask(OPEN_REVIEW)).toEqual({ ok: true, values: {} });
    // A response the channel refused leaves the review open.
    expect(await ask(FAILED_REVIEW)).toEqual({ ok: true, values: {} });
    for (const answered of [REPLIED_REVIEW, SENDING_REVIEW, ACCEPTED_REVIEW]) {
      expect(await ask(answered), answered).toEqual({
        ok: false,
        reason: "refused",
        refusal: {
          code: "invalid_input",
          message: "vayada didn't ask: this review already has a response, or one is on its way.",
        },
      });
    }
    expect(await ask("aeaeaeae-0000-4000-8000-0000000000ff")).toEqual({
      ok: false,
      reason: "missing",
    });
    // Someone who may not read the property's reviews gets no card either.
    expect(
      await ask(
        OPEN_REVIEW,
        READS.filter((key) => key !== "pms.inbox.read"),
      ),
    ).toEqual({ ok: false, reason: "not_allowed" });
  });

  it("finds the record in any letter case", async () => {
    expect(
      await read("room_block_release@1", { propertyId: P1, blockId: BLOCK.toUpperCase() }),
    ).toEqual({ ok: true, values: { expectedVersion: "3" }, undoState: { reason: "staff text" } });
  });

  it("answers missing for a record that is not there, or a block already released", async () => {
    expect(
      await read("room_status_set@1", {
        ...status,
        roomUnitId: OTHER,
        changes: { status: "maintenance" },
      }),
    ).toEqual({ ok: false, reason: "missing" });
    // The room exists, but not in the room type the change names.
    expect(
      await read("room_status_set@1", {
        ...status,
        roomTypeId: OTHER,
        changes: { status: "maintenance" },
      }),
    ).toEqual({ ok: false, reason: "missing" });
    expect(await read("room_block_release@1", { propertyId: P1, blockId: OTHER })).toEqual({
      ok: false,
      reason: "missing",
    });
    expect(await read("room_block_release@1", { propertyId: P1, blockId: RELEASED })).toEqual({
      ok: false,
      reason: "missing",
    });
    expect(await read("thread_mark_done@1", { propertyId: P1, threadId: OTHER })).toEqual({
      ok: false,
      reason: "missing",
    });
    // A room line that is not there, has ended, or was read without its version; a booking
    // that is not there, or that ended without touching its rooms.
    const move = { propertyId: P1, guestBookingId: BOOKING, roomId: R12 };
    for (const [assignmentId, guestBookingId] of [
      [R12, BOOKING],
      [ENDED, BOOKING],
      [OTHER, BOOKING],
      [LINE, OTHER],
      [LINE, EXPIRED],
    ]) {
      expect(
        await read("booking_room_move@1", { ...move, assignmentId, guestBookingId }),
        `${assignmentId} on ${guestBookingId}`,
      ).toEqual({ ok: false, reason: "missing" });
    }
    // Check-in only from assigned, check-out only once checked in; never on a booking with more
    // rooms (the PMS checks those in and out together) or one that ended.
    for (const [key, assignmentId, guestBookingId, status] of [
      ["booking_check_in@1", SOLO, ONE_ROOM, "checked_in"],
      ["booking_check_in@1", SOLO, ONE_ROOM, "canceled"],
      ["booking_check_in@1", LINE, BOOKING, "assigned"],
      ["booking_check_in@1", LINE, EXPIRED, "assigned"],
      ["booking_check_out@1", SOLO, ONE_ROOM, "assigned"],
      ["booking_check_out@1", SOLO, ONE_ROOM, "checked_out"],
      ["booking_check_out@1", CHECKED_IN, BOOKING, "assigned"],
      ["booking_check_out@1", IN_HOUSE, BOOKING, "assigned"],
    ] as const) {
      soloStatus = status;
      expect(
        await read(key, {
          propertyId: P1,
          guestBookingId,
          assignmentId,
          fulfilledAddonSelectionIds: [],
        }),
        `${key} ${assignmentId} on ${guestBookingId} (${status})`,
      ).toEqual({ ok: false, reason: "missing" });
    }
  });

  it("reads only what the person may read, on the delegation's properties", async () => {
    // The member may use P1 only: P2 is outside the delegation.
    expect(
      await read("room_block_release@1", { propertyId: P2, blockId: BLOCK }, { user: MEMBER }),
    ).toEqual({ ok: false, reason: "not_allowed" });
    // Without the inbox read the route itself refuses the conversation.
    expect(
      await read(
        "thread_mark_done@1",
        { propertyId: P1, threadId: THREAD },
        { permissions: ["pms.calendar.read"] },
      ),
    ).toEqual({ ok: false, reason: "not_allowed" });
  });

  it("reads the change request a guest's answer is for on its :hotelId read (VAY-2532 E)", async () => {
    const input = { propertyId: P1, bookingId: BOOKING, reason: "We are full that night." };
    const none = {
      ok: false,
      reason: "refused",
      refusal: {
        code: "invalid_input",
        message: "vayada didn't ask: this booking has no change request waiting for an answer.",
      },
    };
    latestChangeRequest = { id: CHANGE_REQUEST.toUpperCase(), status: "pending" };
    for (const key of ["booking_change_accept@1", "booking_change_decline@1"]) {
      expect(await read(key, input), key).toEqual({
        ok: true,
        values: { changeRequestId: CHANGE_REQUEST },
      });
    }
    // The AI's propertyId is the read's :hotelId.
    expect(changeRequestReads.at(-1)).toEqual([P1, BOOKING]);
    // None, or only one that was answered or withdrawn: nothing to answer.
    latestChangeRequest = null;
    expect(await read("booking_change_accept@1", input)).toEqual(none);
    for (const status of ["approved", "declined", "cancelled"]) {
      latestChangeRequest = { id: CHANGE_REQUEST, status };
      expect(await read("booking_change_decline@1", input), status).toEqual(none);
    }
    // A booking channel's request (an Airbnb alteration) is a person's to answer.
    latestChangeRequest = {
      id: CHANGE_REQUEST,
      status: "pending",
      providerRequest: { state: "pending", allowedActions: [] },
    };
    expect(await read("booking_change_accept@1", input)).toMatchObject({
      ok: false,
      reason: "refused",
      refusal: { code: "invalid_input", message: expect.stringMatching(/Airbnb/) },
    });
    // Another property, or no right to read reservations: not this person's to ask.
    latestChangeRequest = { id: CHANGE_REQUEST, status: "pending" };
    const reads = changeRequestReads.length;
    expect(
      await read("booking_change_accept@1", { ...input, propertyId: P2 }, { user: MEMBER }),
    ).toEqual({ ok: false, reason: "not_allowed" });
    expect(
      await read("booking_change_accept@1", input, {
        permissions: READS.filter((key) => key !== "pms.reservation.read"),
      }),
    ).toEqual({ ok: false, reason: "not_allowed" });
    expect(changeRequestReads.length).toBe(reads);
  });

  it("reads the extras request a guest's answer is for (VAY-2532 E3/E4)", async () => {
    const input = { propertyId: P1, bookingId: BOOKING, reason: "No driver is free that day." };
    const none = {
      ok: false,
      reason: "refused",
      refusal: {
        code: "invalid_input",
        message: "vayada didn't ask: this booking has no extras request waiting for an answer.",
      },
    };
    const extras = (id: string, status: string) => ({ id, status, items: [], totalMinor: "0" });
    extrasRequests = [
      extras("aeaeaeae-0000-4000-8000-0000000000e1", "declined"),
      extras(EXTRAS_REQUEST.toUpperCase(), "pending"),
    ];
    for (const key of ["booking_extras_accept@1", "booking_extras_decline@1"]) {
      expect(await read(key, input), key).toEqual({
        ok: true,
        values: { requestId: EXTRAS_REQUEST },
      });
    }
    // None waiting (only answered ones), or two at once (a guest can't ask twice): nothing to answer.
    for (const answered of [
      [],
      [
        extras(EXTRAS_REQUEST, "accepted"),
        extras("aeaeaeae-0000-4000-8000-0000000000e1", "canceled"),
      ],
      [
        extras(EXTRAS_REQUEST, "pending"),
        extras("aeaeaeae-0000-4000-8000-0000000000e1", "pending"),
      ],
    ]) {
      extrasRequests = answered;
      expect(await read("booking_extras_accept@1", input)).toEqual(none);
    }
    // No right to read reservations: not this person's to ask.
    extrasRequests = [extras(EXTRAS_REQUEST, "pending")];
    expect(
      await read("booking_extras_decline@1", input, {
        permissions: READS.filter((key) => key !== "pms.reservation.read"),
      }),
    ).toEqual({ ok: false, reason: "not_allowed" });
  });

  it("previews a booking request's reject as the person, and keeps the preview until it expires (VAY-2532 D2)", async () => {
    const input = {
      propertyId: P1,
      guestBookingId: BOOKING,
      reason: "Room closed for repairs",
      guestMessage: "We are sorry.",
    };
    const permissions: PermissionKey[] = [...READS, "pms.reservation.update"];
    const until = "2026-12-09T10:10:00.000Z";
    previewAnswer = { previewId: PREVIEW.toUpperCase(), expiresAt: until, impact: {} };
    expect(await read("booking_request_reject@1", input, { permissions })).toEqual({
      ok: true,
      values: { previewId: PREVIEW },
      answerBy: until,
    });
    // The AI's fields and the action, for this booking, as the person, and only a request that
    // waits for the hotel's answer (the route's rule for an AI app's ask, as for staff without
    // the right to cancel bookings).
    expect(previews.at(-1)).toEqual({
      scope: { propertyId: P1, bookingId: BOOKING, actorUserId: expect.any(String) },
      request: {
        action: "reject",
        reason: "Room closed for repairs",
        guestMessage: "We are sorry.",
      },
      permissions: { requestsOnly: true, waitingRequestsOnly: true },
    });
    const { guestMessage: _none, ...noMessage } = input;
    await read("booking_request_reject@1", noMessage, { permissions });
    expect(previews.at(-1)?.request).toEqual({
      action: "reject",
      reason: "Room closed for repairs",
    });

    // A booking that can't be rejected: vayada's words, and no card.
    previewAnswer = new HostActionError("invalid_lifecycle", "The booking is not eligible.");
    expect(await read("booking_request_reject@1", input, { permissions })).toEqual({
      ok: false,
      reason: "refused",
      refusal: {
        code: "invalid_input",
        message: "vayada didn't ask: this booking is not a request waiting for the hotel's answer.",
      },
    });
    // Any other refusal, or a preview that says no expiry: vayada can't check it now.
    previewAnswer = new HostActionError("inventory_unavailable", "No rooms.");
    expect(await read("booking_request_reject@1", input, { permissions })).toEqual({
      ok: false,
      reason: "unavailable",
    });
    for (const answer of [
      { previewId: PREVIEW, impact: {} },
      { previewId: PREVIEW, expiresAt: "later", impact: {} },
    ]) {
      previewAnswer = answer;
      expect(await read("booking_request_reject@1", input, { permissions })).toEqual({
        ok: false,
        reason: "unavailable",
      });
    }
    // Without the right to change reservations the preview is refused: not this person's to ask.
    previewAnswer = { previewId: PREVIEW, expiresAt: until, impact: {} };
    const before = previews.length;
    expect(await read("booking_request_reject@1", input)).toEqual({
      ok: false,
      reason: "not_allowed",
    });
    expect(previews).toHaveLength(before);
    // Another property than the delegation's: refused before any preview.
    expect(
      await read(
        "booking_request_reject@1",
        { ...input, propertyId: P2 },
        { user: MEMBER, permissions },
      ),
    ).toEqual({ ok: false, reason: "not_allowed" });
    expect(previews).toHaveLength(before);
  });

  it("previews a booking's new dates as the person who may edit reservations (VAY-2560)", async () => {
    const input = {
      propertyId: P1,
      guestBookingId: BOOKING,
      checkIn: "2027-02-19",
      checkOut: "2027-02-22",
      reason: "Guest asked by phone",
    };
    const permissions: PermissionKey[] = [...READS, "pms.reservation.update"];
    const until = "2026-12-09T10:10:00.000Z";
    previewAnswer = { previewId: PREVIEW, expiresAt: until, impact: {} };
    // No right to cancel bookings needed, as Edit stay dates.
    expect(await read("booking_dates_change@1", input, { permissions })).toEqual({
      ok: true,
      values: { previewId: PREVIEW },
      answerBy: until,
    });
    expect(previews.at(-1)).toEqual({
      scope: { propertyId: P1, bookingId: BOOKING, actorUserId: expect.any(String) },
      request: {
        action: "edit_dates",
        checkIn: "2027-02-19",
        checkOut: "2027-02-22",
        reason: "Guest asked by phone",
      },
      permissions: { requestsOnly: false, waitingRequestsOnly: true },
    });
    // Dates that can't be had, or a booking that can't move: no card. What stops it on these dates
    // (a closed rate, a minimum stay, too few rooms) is told in vayada's own words, so the AI can
    // try other dates; the booking's own state in this change's words.
    for (const [code, said, message] of [
      [
        "unsupported_edit",
        "The new dates can't be priced: the rate may be closed or restricted on those dates.",
        "vayada didn't ask: The new dates can't be priced: the rate may be closed or restricted " +
          "on those dates.",
      ],
      [
        "inventory_unavailable",
        "The new dates are not available for every booked room.",
        "vayada didn't ask: The new dates are not available for every booked room.",
      ],
      // No words of vayada's to pass on (none, or not plain text): this change's own.
      [
        "unsupported_edit",
        "  ",
        "vayada didn't ask: this booking can't be moved to these dates this way.",
      ],
      [
        "inventory_unavailable",
        "Too\u0007long",
        "vayada didn't ask: these dates are unavailable for this booking.",
      ],
      [
        "payment_adjustment_required",
        "Date editing requires an unpaid pay-at-property booking without purchased add-ons.",
        "vayada didn't ask: only an unpaid pay-at-hotel booking can have its dates changed this way.",
      ],
      [
        "operational_stay_started",
        "This stay has already started.",
        "vayada didn't ask: this stay has already started.",
      ],
    ] as const) {
      previewAnswer = new HostActionError(code, said);
      expect(await read("booking_dates_change@1", input, { permissions }), code).toEqual({
        ok: false,
        reason: "refused",
        refusal: { code: "invalid_input", message },
      });
    }
    // Without the right to edit reservations: refused before any preview.
    previewAnswer = { previewId: PREVIEW, expiresAt: until, impact: {} };
    const before = previews.length;
    expect(await read("booking_dates_change@1", input)).toEqual({
      ok: false,
      reason: "not_allowed",
    });
    expect(previews).toHaveLength(before);
  });

  it("previews a booking's cancel as the person, with who asked, only for someone who may cancel (VAY-2560)", async () => {
    const input = {
      propertyId: P1,
      guestBookingId: BOOKING,
      cancellationKind: "guest_request",
      reason: "Flight cancelled",
      guestMessage: "We are sorry to see you go.",
    };
    const permissions: PermissionKey[] = [
      ...READS,
      "pms.reservation.update",
      "pms.reservation.cancel",
    ];
    const until = "2026-12-09T10:10:00.000Z";
    previewAnswer = { previewId: PREVIEW, expiresAt: until, impact: {} };
    expect(await read("booking_cancel@1", input, { permissions })).toEqual({
      ok: true,
      values: { previewId: PREVIEW },
      answerBy: until,
    });
    expect(previews.at(-1)).toEqual({
      scope: { propertyId: P1, bookingId: BOOKING, actorUserId: expect.any(String) },
      request: {
        action: "cancel",
        cancellationKind: "guest_request",
        reason: "Flight cancelled",
        guestMessage: "We are sorry to see you go.",
      },
      permissions: { requestsOnly: false, waitingRequestsOnly: true },
    });
    // A booking that can't be cancelled this way: vayada's words, and no card.
    for (const [code, message] of [
      [
        "invalid_lifecycle",
        "vayada didn't ask: only a confirmed booking can be cancelled this way.",
      ],
      [
        "channel_action_unavailable",
        "vayada didn't ask: a booking from a booking channel is cancelled through that channel.",
      ],
      [
        "unsupported_edit",
        "vayada didn't ask: the booked cancellation terms can't be applied to this booking, so a " +
          "person cancels it in vayada.",
      ],
    ] as const) {
      previewAnswer = new HostActionError(code, "x");
      expect(await read("booking_cancel@1", input, { permissions }), code).toEqual({
        ok: false,
        reason: "refused",
        refusal: { code: "invalid_input", message },
      });
    }
    // Someone who may change reservations but not cancel them: refused before any preview.
    previewAnswer = { previewId: PREVIEW, expiresAt: until, impact: {} };
    const before = previews.length;
    expect(
      await read("booking_cancel@1", input, {
        permissions: [...READS, "pms.reservation.update"],
      }),
    ).toEqual({ ok: false, reason: "not_allowed" });
    expect(previews).toHaveLength(before);
  });

  // VAY-2663: an MCP change that moves money names the amount vayada read, never the AI's.
  it("reads the money a cancel or date change moves from its preview, or none from another shape", async () => {
    const permissions: PermissionKey[] = [
      ...READS,
      "pms.reservation.update",
      "pms.reservation.cancel",
    ];
    const until = "2026-12-09T10:10:00.000Z";
    const cancel = {
      propertyId: P1,
      guestBookingId: BOOKING,
      cancellationKind: "property",
      reason: "Room closed for repairs",
    };
    previewAnswer = {
      previewId: PREVIEW,
      expiresAt: until,
      impact: {
        currency: "EUR",
        totalAmount: "240.00",
        newTotalAmount: "240.00",
        cardRefund: { paidMinor: "24000", refundMinor: "24000", currency: "EUR" },
      },
    };
    expect(await read("booking_cancel@1", cancel, { permissions })).toEqual({
      ok: true,
      values: { previewId: PREVIEW },
      answerBy: until,
      money: { amountDecimal: "240.00", currency: "EUR" },
    });
    previewAnswer = {
      previewId: PREVIEW,
      expiresAt: until,
      impact: { currency: "EUR", totalAmount: "240.00", newTotalAmount: "320.00" },
    };
    expect(
      await read(
        "booking_dates_change@1",
        {
          propertyId: P1,
          guestBookingId: BOOKING,
          checkIn: "2027-02-19",
          checkOut: "2027-02-23",
          reason: "Guest asked by phone",
        },
        { permissions },
      ),
    ).toMatchObject({ ok: true, money: { amountDecimal: "80.00", currency: "EUR" } });
    // A preview without its money: the change reads, but with no amount (no MCP money change).
    previewAnswer = { previewId: PREVIEW, expiresAt: until, impact: {} };
    expect(await read("booking_cancel@1", cancel, { permissions })).not.toHaveProperty("money");
  });

  it("answers unavailable when the read fails or answers another shape", async () => {
    broken = "throws";
    expect(
      await read("room_status_set@1", { ...status, changes: { status: "maintenance" } }),
    ).toEqual({ ok: false, reason: "unavailable" });
    broken = "shape";
    expect(
      await read("room_status_set@1", { ...status, changes: { status: "maintenance" } }),
    ).toEqual({ ok: false, reason: "unavailable" });
  });
});
