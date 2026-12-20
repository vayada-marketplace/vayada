// Fake storage for every registered AI change (VAY-2522): the real routes run on it, as the
// world's delegated users (actionTestWorld.fixtures.ts). Each records the commands its route
// hands to storage, and plants FORBIDDEN in every answer field the change's allow-list drops.
import { authorityNarrowing, type RequestContext } from "@vayada/backend-auth";
import {
  PMS_ROOM_AMENITIES_CONTRACT_VERSION,
  PMS_ROOM_FACTS_CONTRACT_VERSION,
  PMS_ROOM_PUBLICATION_CONTRACT_VERSION,
} from "@vayada/domain-pms";
import type {
  ManagePhysicalRoomCommand,
  PmsManualBookingCreateCommand,
  PmsManualBookingCreatePort,
} from "@vayada/domain-pms";

import type { buildApp } from "../../app.js";
import type { BookingHostActions } from "../../domains/bookingHostActions.js";
import type { PmsConfirmationEmails } from "../../domains/pmsConfirmationEmails.js";
import type { PmsInboxReplyPort, PmsInboxTriagePort } from "../../domains/pmsInbox.js";
import type { PmsInboxReplyDraftPort } from "../../domains/pmsInboxReplyDrafts.js";
import type { BookingHotelChangeRequestRepository } from "../../routes/bookingChangeRequests.js";
import type { BookingPromoCodesRepository } from "../../routes/bookingPromoCodes.js";
import type { BookingPublicationRoutesOptions } from "../../routes/bookingPublication.js";
import type { PmsOperationsCommandRepository } from "../../routes/pmsOperations.js";
import { ACTION_FIXTURES } from "./actionFixtures.fixtures.js";
import { FORBIDDEN, worldAuthorization } from "./actionTestWorld.fixtures.js";

type AppOptions = NonNullable<Parameters<typeof buildApp>[0]>;

export type ChangeFixture = {
  /** The change's key, e.g. "thread_mark_done@1". */
  action: string;
  /** buildApp options that mount the route on this fixture's fake storage. */
  appOptions: () => Partial<AppOptions>;
  /** The change's stored input for a property: the AI's, with the versions vayada filled in. */
  input: (propertyId: string) => Record<string, unknown>;
  /** The commands the route handed to storage so far. */
  commands: () => readonly unknown[];
  /** For a command that carries the AI's limits to its own rights check: the last one's. */
  narrowing?: () => unknown;
};

const ROOM_TYPE = "eeeeeeee-0000-4000-8000-000000000002";
const ROOM = "eeeeeeee-0000-4000-8000-000000000003";
const THREAD = "eeeeeeee-0000-4000-8000-000000000004";
const BOOKING = "eeeeeeee-0000-4000-8000-000000000005";
const BLOCK = "eeeeeeee-0000-4000-8000-000000000006";
const NOTE = "eeeeeeee-0000-4000-8000-000000000007";
const ASSIGNMENT = "eeeeeeee-0000-4000-8000-000000000009";
const OTHER_ROOM = "eeeeeeee-0000-4000-8000-000000000008";
const SELECTION = "eeeeeeee-0000-4000-8000-00000000000b";
const NOW = "2026-12-01T09:00:00.000Z";

/** VAY-2729: a new hotel's calendar, opened after its rooms. */
const calendarCommands: { propertyId: string; narrowing: unknown }[] = [];
const firstRunCalendarRoutes = () =>
  ({
    hotelFirstRun: () => ({
      async read() {
        throw new Error("not in this fixture");
      },
      async run() {
        throw new Error("not in this fixture");
      },
      async openCalendar(actor: { propertyId: string }, narrowing: unknown) {
        calendarCommands.push({ propertyId: actor.propertyId, narrowing });
        return { ok: true as const, opened: true };
      },
    }),
  }) as unknown as Partial<AppOptions>;

/** VAY-2729: a new hotel's booking page design. */
const designCommands: { propertyId: string; narrowing: unknown; choices: unknown }[] = [];
const bookingDesignRoutes = () =>
  ({
    bookingDesign: {
      propertyAccessRepository: worldAuthorization([]).auth.propertyAccessRepository,
      readPort: {
        async getCurrentDesign() {
          return null;
        },
      },
      commandPort: {
        async upsertDesign(command: {
          propertyId: string;
          expectedRevision: number;
          choices: { primaryColor: string; fontPairing: string };
          authorityNarrowing?: unknown;
        }) {
          designCommands.push({
            propertyId: command.propertyId,
            narrowing: command.authorityNarrowing,
            choices: command.choices,
          });
          return {
            ok: true,
            outcome: "updated",
            design: {
              contractVersion: "booking-design.v1",
              propertyId: command.propertyId,
              revision: command.expectedRevision + 1,
              choices: command.choices,
              createdAt: "2026-12-20T12:00:00.000Z",
            },
          };
        },
      },
    },
  }) as unknown as Partial<AppOptions>;

/** VAY-2729: the Airbnb listing a new hotel is set up from. */
const listingCommands: { propertyId: string; narrowing: unknown; change: unknown }[] = [];
const listingSourceRepository = () =>
  ({
    propertyListingSource: {
      async read() {
        return { revision: 0, listing: null };
      },
      async change(
        scope: { propertyId: string; authorityNarrowing?: unknown },
        change: { listingId: string | null },
      ) {
        listingCommands.push({
          propertyId: scope.propertyId,
          narrowing: scope.authorityNarrowing,
          change,
        });
        return {
          ok: true,
          revision: 1,
          replayed: false,
          listingId: change.listingId,
          previousListingId: null,
        };
      },
    },
  }) as unknown as Partial<AppOptions>;

/** VAY-2532 B1: the resend of a booking confirmation; its job id never reaches the AI. */
const confirmationCommands: unknown[] = [];
const confirmationEmails = {
  async request(propertyId: string, guestBookingId: string, key: string, actorUserId: string) {
    confirmationCommands.push({ propertyId, guestBookingId, key, actorUserId });
    return { jobId: FORBIDDEN };
  },
  async status() {
    return null;
  },
  async close() {},
} as unknown as PmsConfirmationEmails;

/** VAY-2725: setup's "Present your hotel" step; each save is recorded with its AI limits. */
const presentationCommands: { propertyId: string; narrowing: unknown; shortDescription: string }[] =
  [];
const presentationStep = (propertyId: string, revision: number) => ({
  contractVersion: "hotel-catalog-step1.v1",
  propertyId,
  displayName: FORBIDDEN,
  profileRevision: revision,
  supportedLocales: ["en"],
  profile: {
    locale: "en",
    shortDescription: "A quiet villa above the rice fields, ten minutes from the beach.",
    publicSlug: FORBIDDEN,
    amenities: { reviewed: true, keys: ["wifi", "swimming_pool"] },
    media: { coverMediaObjectId: null, galleryMediaObjectIds: [] },
  },
  baseRevisions: {
    "hotel_catalog.profile": FORBIDDEN,
    "hotel_catalog.media": FORBIDDEN,
    "hotel_catalog.amenities": FORBIDDEN,
  },
});
const presentationRepository = {
  async getState(scope: { propertyId: string }) {
    return { readModel: presentationStep(scope.propertyId, 2), presentationAssignments: [] };
  },
  async prepare(command: { propertyId: string }) {
    return {
      kind: "prepared",
      claimToken: "claim",
      mediaRequired: false,
      state: { readModel: presentationStep(command.propertyId, 2), presentationAssignments: [] },
    };
  },
  async save(command: {
    propertyId: string;
    authorityNarrowing?: unknown;
    request: { shortDescription: string };
  }) {
    presentationCommands.push({
      propertyId: command.propertyId,
      narrowing: command.authorityNarrowing,
      shortDescription: command.request.shortDescription,
    });
    return {
      ok: true,
      response: { ...presentationStep(command.propertyId, 3), outcome: "updated" },
    };
  },
  async completeFailure() {
    throw new Error("the media never changes");
  },
  async close() {},
};

/** VAY-2726: the cover and gallery saves (a photo import's and its Undo's), with AI limits. */
const mediaCommands: { propertyId: string; narrowing: unknown; assignments: unknown }[] = [];
const mediaCommandPort = {
  async replacePresentation(command: {
    propertyId: string;
    authorityNarrowing?: unknown;
    assignments: unknown;
  }) {
    mediaCommands.push({
      propertyId: command.propertyId,
      narrowing: command.authorityNarrowing,
      assignments: command.assignments,
    });
    return {
      ok: true,
      response: {
        outcome: "updated",
        profileRevision: 3,
        propertyId: command.propertyId,
        idempotencyKey: FORBIDDEN,
      },
    };
  },
  async assignLogo() {
    throw new Error("no logo here");
  },
};
const IMPORTED = "eeeeeeee-0000-4000-8000-00000000000c";

/** VAY-2727: setup's room type and room count commands, each recorded with its AI limits. */
const roomSetupCommands: { kind: string; narrowing: unknown }[] = [];
const SETUP_ROOM_TYPE = "eeeeeeee-0000-4000-8000-00000000000d";
const setupFacts = {
  name: "Garden double",
  description: "A double room opening onto the garden.",
  category: "standard",
  occupancy: { maxGuests: 2, maxAdults: 2, maxChildren: 0 },
  beds: [{ type: "double", quantity: 1 }],
  bedrooms: 1,
  bathrooms: 1,
  bathroomType: "private",
  size: { value: 24, unit: "sqm" },
};
const setupSnapshot = (propertyId: string, revision: number, facts: unknown = setupFacts) => ({
  contractVersion: PMS_ROOM_FACTS_CONTRACT_VERSION,
  propertyId,
  roomTypeId: SETUP_ROOM_TYPE,
  roomFactsRevision: revision,
  lifecycle: "active",
  facts,
  createdAt: NOW,
  updatedAt: NOW,
});
const record = (kind: string, command: unknown) =>
  roomSetupCommands.push({
    kind,
    narrowing: (command as { authorityNarrowing?: unknown }).authorityNarrowing,
  });
const roomSetup = () =>
  ({
    pmsRoomSetup: {
      facts: {
        commandPort: {
          async createRoomTypeFacts(command: {
            propertyId: string;
            draftRoomId: string;
            facts: unknown;
          }) {
            record("create", command);
            return {
              ok: true,
              response: {
                contractVersion: PMS_ROOM_FACTS_CONTRACT_VERSION,
                outcome: "created",
                roomType: setupSnapshot(command.propertyId, 1, command.facts),
                draftRoomBinding: {
                  propertyId: command.propertyId,
                  draftRoomId: command.draftRoomId,
                  roomTypeId: SETUP_ROOM_TYPE,
                },
                acceptedAt: NOW,
              },
            };
          },
          async updateRoomTypeFacts(command: {
            propertyId: string;
            expectedRevision: number;
            facts: unknown;
          }) {
            record("update", command);
            return {
              ok: true,
              response: {
                contractVersion: PMS_ROOM_FACTS_CONTRACT_VERSION,
                outcome: "updated",
                roomType: setupSnapshot(
                  command.propertyId,
                  command.expectedRevision + 1,
                  command.facts,
                ),
                acceptedAt: NOW,
              },
            };
          },
          async safeDeleteRoomType(command: { propertyId: string; expectedRevision: number }) {
            record("delete", command);
            return {
              ok: true,
              response: {
                contractVersion: PMS_ROOM_FACTS_CONTRACT_VERSION,
                outcome: "deleted",
                propertyId: command.propertyId,
                roomTypeId: SETUP_ROOM_TYPE,
                lifecycle: "inactive",
                deletedRevision: command.expectedRevision + 1,
                acceptedAt: NOW,
              },
            };
          },
        },
        factsReadPort: {
          async getRoomTypeFacts(propertyId: string) {
            return setupSnapshot(propertyId, 1);
          },
          async listRoomTypeFacts(propertyId: string) {
            return [setupSnapshot(propertyId, 1)];
          },
        },
        bindingReadPort: {
          async getDraftRoomTypeBinding() {
            return null;
          },
        },
        unitReadPort: {
          async listPhysicalRoomUnitIdentities() {
            return [];
          },
        },
        capacityReadPort: {
          async getRoomTypeCapacity(propertyId: string) {
            return {
              contractVersion: PMS_ROOM_FACTS_CONTRACT_VERSION,
              propertyId,
              roomTypeId: SETUP_ROOM_TYPE,
              roomUnitsRevision: 1,
              activeUnitCount: 1,
              capturedAt: NOW,
            };
          },
        },
      },
      physicalUnits: {
        commandPort: {
          async reconcilePhysicalRoomUnits(command: {
            propertyId: string;
            roomTypeId: string;
            expectedRevision: number;
            targetActiveUnitCount: number;
            narrowing?: unknown;
          }) {
            roomSetupCommands.push({ kind: "count", narrowing: command.narrowing });
            return {
              ok: true,
              response: {
                contractVersion: PMS_ROOM_FACTS_CONTRACT_VERSION,
                outcome: "reconciled",
                propertyId: command.propertyId,
                roomTypeId: command.roomTypeId,
                previousActiveUnitCount: 1,
                capacity: {
                  contractVersion: PMS_ROOM_FACTS_CONTRACT_VERSION,
                  propertyId: command.propertyId,
                  roomTypeId: command.roomTypeId,
                  roomUnitsRevision: command.expectedRevision + 1,
                  activeUnitCount: command.targetActiveUnitCount,
                  capturedAt: NOW,
                },
                // One room before: the rest are added.
                addedUnits: Array.from(
                  { length: command.targetActiveUnitCount - 1 },
                  (_, index) => ({
                    contractVersion: PMS_ROOM_FACTS_CONTRACT_VERSION,
                    propertyId: command.propertyId,
                    roomTypeId: command.roomTypeId,
                    roomUnitId: `eeeeeeee-0000-4000-8000-0000000001${String(index).padStart(2, "0")}`,
                    lifecycle: "active",
                    operationalLabel: null,
                    operationalLabelStatus: "unverified",
                  }),
                ),
                retiredUnitIds: [],
                acceptedAt: NOW,
              },
            };
          },
        },
      },
    },
  }) as unknown as Partial<AppOptions>;

/** VAY-2727 B1/B2: a room type's amenities and photos, each command recorded with its AI limits. */
const roomAmenities = () =>
  ({
    pmsRoomPublication: {
      amenitiesCommandPort: {
        async confirmRoomTypeAmenities(command: {
          propertyId: string;
          roomTypeId: string;
          expectedRoomAmenitiesRevision: number;
          amenities: string[];
        }) {
          record("amenities", command);
          return {
            ok: true,
            response: {
              contractVersion: PMS_ROOM_AMENITIES_CONTRACT_VERSION,
              outcome: "confirmed",
              roomAmenities: {
                contractVersion: PMS_ROOM_AMENITIES_CONTRACT_VERSION,
                propertyId: command.propertyId,
                roomTypeId: command.roomTypeId,
                roomAmenitiesRevision: command.expectedRoomAmenitiesRevision + 1,
                reviewed: true,
                amenities: command.amenities,
                reviewedAt: NOW,
              },
              acceptedAt: NOW,
            },
          };
        },
      },
      mediaCommandPort: {
        async assignRoomTypeMedia(command: {
          propertyId: string;
          roomTypeId: string;
          expectedRoomMediaRevision: number;
          assignments: unknown[];
        }) {
          record("media", command);
          return {
            ok: true,
            response: {
              contractVersion: PMS_ROOM_PUBLICATION_CONTRACT_VERSION,
              outcome: "assigned",
              propertyId: command.propertyId,
              roomTypeId: command.roomTypeId,
              roomMediaRevision: command.expectedRoomMediaRevision + 1,
              assignments: command.assignments,
              acceptedAt: NOW,
            },
          };
        },
      },
      // VAY-2727 B2: a room photo import downloads and stores nothing here.
      photoImports: {
        async fetchImage() {
          return { ok: true, bytes: Buffer.from([0xff, 0xd8, 0xff]), contentType: "image/jpeg" };
        },
        async createMedia() {
          return { ok: true, mediaObjectId: "eeeeeeee-0000-4000-8000-0000000000e1" };
        },
        mediaReadPort: {
          async readRoomTypeMedia() {
            return { roomMediaRevision: 1, assignments: [], legacyPhotos: false, maxPhotos: 20 };
          },
        },
      },
      snapshotPort: {
        async getRoomPublicationSnapshot(input: { propertyId: string }) {
          const sourceRevisions = {
            roomFactsRevision: 1,
            roomUnitsRevision: 1,
            roomMediaRevision: 1,
            // A reviewed list: saved at least once.
            roomAmenitiesRevision: 2,
          };
          const room = {
            propertyId: input.propertyId,
            roomTypeId: SETUP_ROOM_TYPE,
            facts: setupFacts,
            activeUnitCount: 1,
            media: [],
            amenities: ["wifi"],
            sourceRevisions,
            sourceRevision: "room-1",
          };
          return {
            contractVersion: PMS_ROOM_PUBLICATION_CONTRACT_VERSION,
            propertyId: input.propertyId,
            status: "ready",
            rooms: [room],
            blockers: [],
            sourceRevision: JSON.stringify([[SETUP_ROOM_TYPE, "room-1"]]),
          };
        },
      },
    },
  }) as unknown as Partial<AppOptions>;

/** The PMS read storage the PMS routes need to be mounted at all. */
const pmsRoutes = () => ACTION_FIXTURES.find((f) => f.action === "rooms_list@1")!.appOptions();

const commandMeta = {
  contractVersion: "pms-operations.v1",
  commandId: FORBIDDEN,
  idempotencyKey: FORBIDDEN,
  acceptedAt: NOW,
  sideEffects: [],
};

const triageInputs: Parameters<PmsInboxTriagePort["transition"]>[0][] = [];
const triagePort: PmsInboxTriagePort = {
  async transition(input) {
    triageInputs.push(input);
    return {
      ok: true,
      value: {
        propertyId: input.propertyId,
        threadId: input.threadId,
        attentionState:
          input.action === "done"
            ? "done"
            : input.action === "follow_up"
              ? "follow_up"
              : "needs_attention",
        followUpAt: input.followUpAt,
        threadVersion: input.expectedThreadVersion + 1,
      },
    };
  },
};

const roomCommands: ManagePhysicalRoomCommand[] = [];
const roomPort = {
  async managePhysicalRoom(command: ManagePhysicalRoomCommand) {
    roomCommands.push(command);
    return {
      ok: true as const,
      response: {
        propertyId: command.propertyId,
        roomTypeId: command.roomTypeId,
        roomUnitId: ROOM,
        roomUnitsRevision: command.expectedRevision + 1,
        outcome: "updated" as const,
      },
    };
  },
};

const opsCommands: unknown[] = [];
const block = (status: "active" | "released") => ({
  blockId: BLOCK,
  version: "2",
  roomTypeId: ROOM_TYPE,
  roomId: ROOM,
  startsOn: "2026-12-10",
  endsOn: "2026-12-12",
  blockedCount: 1,
  reason: `${FORBIDDEN}: staff free text`,
  status,
  sourceSummary: FORBIDDEN,
});
const opsRepository = {
  async createPrivateNote(command: { propertyId: string }) {
    opsCommands.push(command);
    return {
      ok: true,
      note: {
        noteId: "note-1",
        body: FORBIDDEN,
        authorUserId: FORBIDDEN,
        authorDisplayName: FORBIDDEN,
        createdAt: NOW,
        auditMetadata: { requestId: FORBIDDEN },
      },
      commandMeta,
    };
  },
  async deletePrivateNote(command: { noteId: string }) {
    opsCommands.push(command);
    return { ok: true, noteId: command.noteId, commandMeta };
  },
  async createRoomBlocks(command: unknown) {
    opsCommands.push(command);
    return { ok: true, items: [block("active")], commandMeta };
  },
  async updateRoomBlock(command: unknown) {
    opsCommands.push(command);
    return { ok: true, items: [block("active")], commandMeta };
  },
  async releaseRoomBlock(command: unknown) {
    opsCommands.push(command);
    return { ok: true, items: [block("released")], commandMeta };
  },
  async releaseRoomBlocks(command: unknown) {
    opsCommands.push(command);
    return { ok: true, items: [block("released")], commandMeta };
  },
  async executeAssignmentCommand(command: { guestBookingId: string }) {
    opsCommands.push(command);
    return { ok: true, reservation: changedReservation(command.guestBookingId), commandMeta };
  },
  async executeCheckInCommand(command: { guestBookingId: string }) {
    opsCommands.push(command);
    return { ok: true, reservation: changedReservation(command.guestBookingId), commandMeta };
  },
  async reverseCheckIn(command: { guestBookingId: string }) {
    opsCommands.push(command);
    return { ok: true, reservation: changedReservation(command.guestBookingId), commandMeta };
  },
  async markBookingPaid(command: { guestBookingId: string }) {
    opsCommands.push(command);
    return { ok: true, reservation: changedReservation(command.guestBookingId), commandMeta };
  },
  async acceptBooking(command: { guestBookingId: string }) {
    opsCommands.push(command);
    return { ok: true, reservation: changedReservation(command.guestBookingId), commandMeta };
  },
  async executeCheckOutCommand(command: { guestBookingId: string }) {
    opsCommands.push(command);
    return {
      ok: true,
      reservation: changedReservation(command.guestBookingId),
      checkout: { completedAt: NOW, pendingFlags: [FORBIDDEN] },
      charges: [{ chargeId: FORBIDDEN, label: FORBIDDEN, amountDecimal: FORBIDDEN }],
      commandMeta,
    };
  },
} as unknown as PmsOperationsCommandRepository;

const bookingCommands: PmsManualBookingCreateCommand[] = [];
/** Manual booking storage: retry keys, the balance and the payment record in dropped fields. */
const bookingPort: PmsManualBookingCreatePort = {
  async createManualBooking(command) {
    bookingCommands.push(command);
    return {
      contractVersion: command.contractVersion,
      outcome: "created",
      commandId: FORBIDDEN,
      idempotencyKey: FORBIDDEN,
      guestBookingId: BOOKING,
      bookingReference: "VY-TEST-1",
      bookingChannel: "direct",
      directSource: command.directSource,
      stayCount: 1,
      checkIn: "2026-12-12",
      checkOut: "2026-12-14",
      total: { amountDecimal: "360.00", currency: "EUR" },
      balance: { amountDecimal: FORBIDDEN, currency: "EUR" },
      paymentStatus: "unpaid",
      paymentEvidenceId: FORBIDDEN,
      rearrangedBookingCount: 0,
      sideEffects: ["calendar_refresh", "ari_changed", "audit_event"],
    };
  },
};

const priceCommands: { propertyId: string; command: unknown; narrowing: unknown }[] = [];
type PricingCommands = ReturnType<NonNullable<AppOptions["replacementPricing"]>["commands"]>;
/** Pricing storage for a bulk price change: the AI's limits as the rights check gets them. */
const pricingRoutes = (): Partial<AppOptions> => ({
  replacementPricing: {
    commands: (context: RequestContext) =>
      ({
        async bulkChange(propertyId: string, command: unknown) {
          priceCommands.push({ propertyId, command, narrowing: authorityNarrowing(context) });
          return { revision: 8, replayed: false, prices: 2, minStay: 0, requestHash: FORBIDDEN };
        },
        // VAY-2641: the Undo of a bulk price change.
        async bulkChangeUndo(propertyId: string, command: unknown) {
          priceCommands.push({ propertyId, command, narrowing: authorityNarrowing(context) });
          return {
            revision: 9,
            replayed: false,
            restored: 2,
            kept: 0,
            keptCells: [],
            currency: "EUR",
            scale: 2,
            requestHash: FORBIDDEN,
          };
        },
        // VAY-2728: a new hotel's first price for a room type.
        async firstPrices(propertyId: string, command: unknown) {
          priceCommands.push({ propertyId, command, narrowing: authorityNarrowing(context) });
          return {
            revision: 1,
            replayed: false,
            roomTypeId: SETUP_ROOM_TYPE,
            currency: "EUR",
            pricePerNightMinor: FORBIDDEN,
            freeCancellationDays: 7,
          };
        },
      }) as unknown as PricingCommands,
  },
});

/** A booking after a room change: guest data and amounts in every field the change drops. */
const changedReservation = (guestBookingId: string) => ({
  guestBookingId,
  bookingReference: FORBIDDEN,
  status: "confirmed",
  source: "manual",
  stay: { checkIn: "2026-12-10", checkOut: "2026-12-12", adults: 2, children: 0 },
  primaryGuest: {
    displayName: FORBIDDEN,
    email: FORBIDDEN,
    phone: FORBIDDEN,
    countryCode: FORBIDDEN,
    specialRequests: FORBIDDEN,
  },
  addOns: [],
  assignments: [
    {
      assignmentId: ASSIGNMENT,
      roomTypeId: ROOM_TYPE,
      ratePlanId: FORBIDDEN,
      roomId: OTHER_ROOM,
      roomNumber: "14",
      position: 1,
      assignmentStatus: "assigned",
      channel: "direct",
      assignedAt: NOW,
      // Kept: Undo moves the room back at the version the move left (VAY-2559).
      version: "2026-12-10T08:00:00.000Z",
      nightly: [
        { serviceDate: "2026-12-10", applied: { amountDecimal: FORBIDDEN, currency: "EUR" } },
      ],
    },
  ],
  checkin: { completedAt: null, pendingFlags: [] },
  checkout: { completedAt: null, pendingFlags: [] },
  privateNoteCount: 0,
  additionalGuestCount: 0,
  pricing: { totalDecimal: FORBIDDEN },
});

// VAY-2527: promo codes made through the real Booking Admin route, on fake storage.
// VAY-2532 F: the booking page's publication, ready to publish, never published before.
const MANIFEST_HASH = `sha256:${"a".repeat(64)}`;
const READINESS_HASH = `sha256:${"b".repeat(64)}`;
const publicationCommands: unknown[] = [];
const publicationRoutes = (): BookingPublicationRoutesOptions => ({
  propertyAccessRepository: worldAuthorization([]).auth.propertyAccessRepository,
  publicSiteServesPublications: true,
  readinessProvider: {
    async getBookingReadiness({ propertyId }) {
      return {
        outcome: "evaluated",
        contractVersion: "onboarding-product-readiness.v1",
        propertyId,
        product: "booking",
        status: "ready",
        sourceManifest: {},
        groups: [],
        evaluatedAt: "2026-12-09T14:02:00.000Z",
        sourceManifestHash: MANIFEST_HASH,
        readinessHash: READINESS_HASH,
      } as unknown as Awaited<
        ReturnType<BookingPublicationRoutesOptions["readinessProvider"]["getBookingReadiness"]>
      >;
    },
  },
  repository: {
    async requestPublication(command) {
      publicationCommands.push(command);
      return {
        ok: true,
        operation: {
          operationId: "eeeeeeee-0000-4000-8000-0000000000f1",
          propertyId: command.propertyId,
          status: "pending",
          expectedActiveContentRevisionId: command.expectedActiveContentRevisionId,
          resultContentRevisionId: null,
          failureCode: null,
          requestedAt: FORBIDDEN,
          updatedAt: FORBIDDEN,
          completedAt: null,
        },
      };
    },
    async getPublicationStatus() {
      return null;
    },
    async getPublicationReview(input) {
      return {
        propertyId: input.propertyId,
        activeContentRevisionId: null,
        publishedUrl: null,
        latestOperation: null,
        recoveredOperation: null,
      };
    },
  },
});

const promoCommands: unknown[] = [];
const promoRepository: BookingPromoCodesRepository = {
  async listPromoCodesByHotelId() {
    return [];
  },
  async createPromoCodeByHotelId(hotelId, body, write) {
    promoCommands.push({ hotelId, body, write });
    return {
      promoCodeId: "eeeeeeee-0000-4000-8000-00000000000c",
      hotelId: FORBIDDEN,
      propertyId: FORBIDDEN,
      code: body.code,
      discountType: body.discountType,
      discountValue: body.discountValue,
      minBookingValue: FORBIDDEN,
      applicableRoomIds: body.applicableRoomIds,
      validFrom: body.validFrom,
      validUntil: body.validUntil,
      stayDateFrom: body.stayDateFrom,
      stayDateUntil: body.stayDateUntil,
      isActive: body.isActive,
      maxUses: body.maxUses,
      currentUses: 0,
      createdAt: FORBIDDEN,
      updatedAt: FORBIDDEN,
      managedBy: FORBIDDEN,
    };
  },
  async updatePromoCodeByHotelId() {
    throw new Error("no AI change updates a promo code");
  },
  async retirePromoCodeByHotelId() {
    throw new Error("no AI change deletes a promo code");
  },
};
/** A month from now: inside the AI's 90 days whenever the tests run. */
const inAMonth = () => new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);

/** VAY-2527: the reply draft store, recording what the routes asked it to do. */
const DRAFT = "eeeeeeee-0000-4000-8000-00000000000c";
const draftCommands: unknown[] = [];
const draftPort: PmsInboxReplyDraftPort = {
  async find() {
    return null;
  },
  async save(input) {
    draftCommands.push(input);
    return {
      ok: true,
      replayed: false,
      value: {
        propertyId: input.propertyId,
        threadId: input.threadId,
        draftId: DRAFT,
        createdAt: NOW,
      },
    };
  },
  async discard(input) {
    draftCommands.push(input);
    return {
      ok: true,
      replayed: false,
      value: {
        propertyId: input.propertyId,
        threadId: input.threadId,
        draftId: input.draftId,
        discarded: true,
      },
    };
  },
};

/**
 * VAY-2532: the Inbox's Send. The real command checks that an AI request runs an operation someone
 * said Yes to (its PostgreSQL test proves the refusals); here it records what reached it.
 */
const messageCommands: Parameters<PmsInboxReplyPort["reply"]>[0][] = [];
const replyPort: PmsInboxReplyPort = {
  async reply(input) {
    messageCommands.push(input);
    return {
      ok: true,
      value: {
        propertyId: input.propertyId,
        threadId: input.threadId,
        messageId: "eeeeeeee-0000-4000-8000-00000000000d",
        threadVersion: input.expectedThreadVersion + 1,
        delivery: {
          state: "queued",
          channel: "email",
          reasonCode: null,
          providerAcknowledgedAt: null,
          origin: "vayada",
        },
        acceptedAt: NOW,
      },
    };
  },
};

// VAY-2532 E: a guest's date change request, answered on the PMS booking.
const CHANGE_REQUEST = "eeeeeeee-0000-4000-8000-00000000000d";
const changeDecisions: unknown[] = [];
const changeRequestAnswer = (status: string) => ({
  id: CHANGE_REQUEST,
  bookingId: BOOKING,
  status,
  requestedCheckIn: "2026-12-13",
  requestedCheckOut: "2026-12-16",
  declineReason: FORBIDDEN,
});
const changeRequestRepository: BookingHotelChangeRequestRepository = {
  async findLatestChangeRequest() {
    return changeRequestAnswer("pending");
  },
  async acceptChangeRequest(propertyId, bookingId, changeRequestId, context) {
    changeDecisions.push({ propertyId, bookingId, changeRequestId, context });
    return changeRequestAnswer("approved");
  },
  async declineChangeRequest(propertyId, bookingId, changeRequestId, note, context) {
    changeDecisions.push({ propertyId, bookingId, changeRequestId, note, context });
    return changeRequestAnswer("declined");
  },
  // VAY-2532 E3/E4: the extras a guest asked for after booking.
  async findExtrasRequests() {
    return [extrasRequestAnswer("pending")];
  },
  async decideExtrasRequest(propertyId, bookingId, requestId, decision, note, context) {
    changeDecisions.push({ propertyId, bookingId, requestId, decision, note, context });
    return extrasRequestAnswer(decision === "accept" ? "accepted" : "declined");
  },
};
const EXTRAS_REQUEST = "eeeeeeee-0000-4000-8000-00000000000e";
function extrasRequestAnswer(status: "pending" | "accepted" | "declined") {
  return {
    id: EXTRAS_REQUEST,
    status,
    items: [],
    totalMinor: "35000000",
    currency: "IDR",
    createdAt: "2026-12-01T09:00:00.000Z",
    decidedAt: null,
    note: FORBIDDEN,
  };
}

/** VAY-2532 D2: a booking request's reject preview and its Apply. */
const PREVIEW = "eeeeeeee-0000-4000-8000-00000000000f";
/** VAY-2560: a cancel's preview, applied on the same route as the reject's. */
const CANCEL_PREVIEW = "eeeeeeee-0000-4000-8000-0000000000cf";
const DATES_PREVIEW = "eeeeeeee-0000-4000-8000-0000000000df";
const hostActionApplies: unknown[] = [];
const hostActions: BookingHostActions = {
  async preview() {
    return {
      previewId: PREVIEW,
      expiresAt: "2026-12-01T09:10:00.000Z",
      impact: FORBIDDEN as never,
    };
  },
  async findAction(_scope, previewId) {
    return previewId === PREVIEW
      ? "reject"
      : previewId === CANCEL_PREVIEW
        ? "cancel"
        : previewId === DATES_PREVIEW
          ? "edit_dates"
          : null;
  },
  async findPreview() {
    return null;
  },
  // The domain checks that a person said Yes to this preview (its own test proves the refusals).
  async apply(scope, previewId, idempotencyKey, permissions, aiChange) {
    hostActionApplies.push({ scope, previewId, idempotencyKey, permissions, aiChange });
    return { bookingId: scope.bookingId, lifecycleStatus: FORBIDDEN };
  },
  async retryCardRefund() {
    throw new Error("not used");
  },
  async close() {},
};

/** VAY-2527: a guest review's response draft. */
const REVIEW = "dddddddd-0000-4000-8000-0000000000e1";
const reviewDraftCommands: unknown[] = [];
const reviewPublishCommands: unknown[] = [];
const reviewRepository = {
  // VAY-2532: here every executor request runs an operation someone said Yes to (the route's own
  // test proves the refusals).
  async askedFirstAiChange(_operationId: string, expected: { action: string }) {
    return expected.action === "review_reply_publish";
  },
  replies: {
    async submit(_context: unknown, propertyId: string, reviewId: string, text: string) {
      reviewPublishCommands.push({ propertyId, reviewId, text });
      return { state: "accepted", draft: text };
    },
  },
  async list() {
    return { items: [], total: 0 };
  },
  async get(_context: unknown, _propertyId: string, reviewId: string) {
    return reviewId === REVIEW
      ? {
          reviewId: REVIEW,
          channel: "booking.com",
          guestDisplayName: "Test Guest",
          rating: "9.0",
          body: "Lovely stay.",
          replyBody: null,
          reviewedAt: NOW,
          updatedAt: NOW,
          replySubmission: null,
        }
      : null;
  },
  replyDrafts: {
    async findMany(_propertyId: string, reviewIds: readonly string[]) {
      return new Map(
        reviewIds.includes(REVIEW)
          ? [
              [
                REVIEW,
                {
                  id: DRAFT,
                  text: "Thank you for staying with us.",
                  createdAt: NOW,
                  madeByAi: { forUserId: "u", forName: null },
                },
              ],
            ]
          : [],
      );
    },
    async save(input: { propertyId: string; reviewId: string }) {
      reviewDraftCommands.push(input);
      return {
        ok: true,
        replayed: false,
        value: {
          propertyId: input.propertyId,
          reviewId: input.reviewId,
          draftId: DRAFT,
          createdAt: NOW,
        },
      };
    },
    async discard(input: { propertyId: string; reviewId: string; draftId: string }) {
      reviewDraftCommands.push(input);
      return {
        ok: true,
        replayed: false,
        value: {
          propertyId: input.propertyId,
          reviewId: input.reviewId,
          draftId: input.draftId,
          discarded: true,
        },
      };
    },
  },
} as unknown as AppOptions["pmsReviewRepository"];

const threadFixture = (action: string, extra: Record<string, unknown> = {}): ChangeFixture => ({
  action,
  appOptions: () => ({ ...pmsRoutes(), pmsInboxTriagePort: triagePort }),
  input: (propertyId) => ({ propertyId, threadId: THREAD, expectedThreadVersion: 4, ...extra }),
  commands: () => triageInputs,
  narrowing: () => triageInputs.at(-1)?.narrowing,
});

export const CHANGE_FIXTURES: readonly ChangeFixture[] = [
  {
    action: "booking_note_add@1",
    appOptions: () => ({ ...pmsRoutes(), pmsOperationsCommandRepository: opsRepository }),
    input: (propertyId) => ({ propertyId, guestBookingId: BOOKING, body: "Late arrival, ~23:00" }),
    commands: () => opsCommands,
  },
  {
    action: "booking_note_delete@1",
    appOptions: () => ({ ...pmsRoutes(), pmsOperationsCommandRepository: opsRepository }),
    input: (propertyId) => ({
      propertyId,
      guestBookingId: BOOKING,
      noteId: NOTE,
      expectedEditedAt: null,
    }),
    commands: () => opsCommands,
  },
  {
    action: "room_block_create@1",
    appOptions: () => ({ ...pmsRoutes(), pmsOperationsCommandRepository: opsRepository }),
    input: (propertyId) => ({
      propertyId,
      roomTypeId: ROOM_TYPE,
      roomIds: [ROOM],
      startsOn: "2026-12-10",
      endsOn: "2026-12-12",
      reason: "Painting",
    }),
    commands: () => opsCommands,
  },
  {
    action: "room_block_release@1",
    appOptions: () => ({ ...pmsRoutes(), pmsOperationsCommandRepository: opsRepository }),
    input: (propertyId) => ({ propertyId, blockId: BLOCK, expectedVersion: "1" }),
    commands: () => opsCommands,
  },
  {
    action: "room_block_release_many@1",
    appOptions: () => ({ ...pmsRoutes(), pmsOperationsCommandRepository: opsRepository }),
    input: (propertyId) => ({ propertyId, blockIds: [BLOCK], expectedVersions: ["1"] }),
    commands: () => opsCommands,
  },
  {
    action: "room_status_set@1",
    appOptions: () => ({ pmsPhysicalRoomManagement: { commandPort: roomPort } }),
    input: (propertyId) => ({
      propertyId,
      roomTypeId: ROOM_TYPE,
      roomUnitId: ROOM,
      expectedRevision: 2,
      changes: { status: "maintenance" },
    }),
    commands: () => roomCommands,
    narrowing: () => roomCommands.at(-1)?.narrowing,
  },
  {
    action: "property_presentation_set@1",
    appOptions: () =>
      ({
        hotelCatalogStep1: {
          repository: presentationRepository,
          mediaCommands: {
            async replacePresentation() {
              throw new Error("the media never changes");
            },
          },
        },
      }) as unknown as Partial<AppOptions>,
    input: (propertyId) => ({
      propertyId,
      expectedProfileRevision: 2,
      locale: "en",
      shortDescription: "A quiet villa above the rice fields, ten minutes from the beach.",
      amenities: { reviewed: true, keys: ["wifi", "garden"] },
      media: { coverMediaObjectId: null, galleryMediaObjectIds: [] },
    }),
    commands: () => presentationCommands,
    narrowing: () => presentationCommands.at(-1)?.narrowing,
  },
  {
    action: "property_photos_import@1",
    appOptions: () =>
      ({
        hotelCatalogStep1: {
          repository: presentationRepository,
          mediaCommands: mediaCommandPort,
          photoImports: {
            async fetchImage() {
              return {
                ok: true,
                bytes: Buffer.from([0xff, 0xd8, 0xff]),
                contentType: "image/jpeg",
              };
            },
            async createMedia() {
              return { ok: true, mediaObjectId: IMPORTED };
            },
          },
        },
      }) as unknown as Partial<AppOptions>,
    input: (propertyId) => ({
      propertyId,
      expectedProfileRevision: 2,
      urls: ["https://a0.muscache.com/im/pictures/hosting/one.jpeg"],
    }),
    commands: () => mediaCommands,
    narrowing: () => mediaCommands.at(-1)?.narrowing,
  },
  {
    action: "listing_source_set@1",
    appOptions: listingSourceRepository,
    input: (propertyId) => ({
      propertyId,
      expectedRevision: 0,
      listingUrl: "https://www.airbnb.com/rooms/12345678",
    }),
    commands: () => listingCommands,
    narrowing: () => listingCommands.at(-1)?.narrowing,
  },
  {
    action: "booking_design_set@1",
    appOptions: bookingDesignRoutes,
    input: (propertyId) => ({
      propertyId,
      expectedRevision: 1,
      primaryColor: "#2D6A4F",
      fontPairing: "grand-classic",
    }),
    commands: () => designCommands,
    narrowing: () => designCommands.at(-1)?.narrowing,
  },
  {
    action: "calendar_open@1",
    appOptions: firstRunCalendarRoutes,
    input: (propertyId) => ({ propertyId }),
    commands: () => calendarCommands,
    narrowing: () => calendarCommands.at(-1)?.narrowing,
  },
  {
    action: "listing_source_restore@1",
    appOptions: listingSourceRepository,
    input: (propertyId) => ({ propertyId, expectedRevision: 1, listingId: null }),
    commands: () => listingCommands,
    narrowing: () => listingCommands.at(-1)?.narrowing,
  },
  {
    action: "property_media_presentation_restore@1",
    appOptions: () =>
      ({ propertyMediaCommandRepository: mediaCommandPort }) as unknown as Partial<AppOptions>,
    input: (propertyId) => ({
      propertyId,
      expectedProfileRevision: 3,
      assignments: [{ mediaObjectId: IMPORTED, role: "gallery", altText: null, sortOrder: 0 }],
    }),
    commands: () => mediaCommands,
    narrowing: () => mediaCommands.at(-1)?.narrowing,
  },
  {
    action: "room_type_create@1",
    appOptions: roomSetup,
    input: (propertyId) => ({
      propertyId,
      draftRoomId: "ai-garden-double",
      expectedRevision: 0,
      facts: setupFacts,
    }),
    commands: () => roomSetupCommands,
    narrowing: () => roomSetupCommands.at(-1)?.narrowing,
  },
  {
    action: "room_type_update@1",
    appOptions: roomSetup,
    input: (propertyId) => ({
      propertyId,
      roomTypeId: SETUP_ROOM_TYPE,
      expectedRevision: 1,
      facts: { ...setupFacts, name: "Garden double with terrace" },
    }),
    commands: () => roomSetupCommands,
    narrowing: () => roomSetupCommands.at(-1)?.narrowing,
  },
  {
    action: "room_count_set@1",
    appOptions: roomSetup,
    input: (propertyId) => ({
      propertyId,
      roomTypeId: SETUP_ROOM_TYPE,
      expectedRevision: 1,
      targetActiveUnitCount: 3,
    }),
    commands: () => roomSetupCommands,
    narrowing: () => roomSetupCommands.at(-1)?.narrowing,
  },
  {
    action: "room_amenities_set@1",
    appOptions: roomAmenities,
    input: (propertyId) => ({
      propertyId,
      roomTypeId: SETUP_ROOM_TYPE,
      expectedRoomAmenitiesRevision: 2,
      amenities: ["wifi", "balcony"],
    }),
    commands: () => roomSetupCommands,
    narrowing: () => roomSetupCommands.at(-1)?.narrowing,
  },
  {
    action: "room_photos_import@1",
    appOptions: roomAmenities,
    input: (propertyId) => ({
      propertyId,
      roomTypeId: SETUP_ROOM_TYPE,
      expectedRoomMediaRevision: 1,
      urls: ["https://a0.muscache.com/im/pictures/room-1.jpg"],
    }),
    commands: () => roomSetupCommands,
    narrowing: () => roomSetupCommands.at(-1)?.narrowing,
  },
  {
    action: "room_media_restore@1",
    appOptions: roomAmenities,
    input: (propertyId) => ({
      propertyId,
      roomTypeId: SETUP_ROOM_TYPE,
      expectedRoomMediaRevision: 1,
      assignments: [],
    }),
    commands: () => roomSetupCommands,
    narrowing: () => roomSetupCommands.at(-1)?.narrowing,
  },
  {
    action: "room_type_setup_delete@1",
    appOptions: roomSetup,
    input: (propertyId) => ({ propertyId, roomTypeId: SETUP_ROOM_TYPE, expectedRevision: 1 }),
    commands: () => roomSetupCommands,
    narrowing: () => roomSetupCommands.at(-1)?.narrowing,
  },
  {
    action: "booking_room_move@1",
    appOptions: () => ({ ...pmsRoutes(), pmsOperationsCommandRepository: opsRepository }),
    input: (propertyId) => ({
      propertyId,
      guestBookingId: BOOKING,
      assignmentId: ASSIGNMENT,
      roomId: OTHER_ROOM,
      expectedVersion: "2026-12-01T08:00:00.000Z",
    }),
    commands: () => opsCommands,
  },
  {
    action: "booking_check_in@1",
    appOptions: () => ({ ...pmsRoutes(), pmsOperationsCommandRepository: opsRepository }),
    input: (propertyId) => ({
      propertyId,
      guestBookingId: BOOKING,
      assignmentId: ASSIGNMENT,
      expectedVersion: "2026-12-01T08:00:00.000Z",
    }),
    commands: () => opsCommands,
  },
  {
    action: "booking_check_in_reverse@1",
    appOptions: () => ({ ...pmsRoutes(), pmsOperationsCommandRepository: opsRepository }),
    input: (propertyId) => ({
      propertyId,
      guestBookingId: BOOKING,
      assignmentId: ASSIGNMENT,
      expectedVersion: "2026-12-01T08:00:00.000Z",
    }),
    commands: () => opsCommands,
  },
  {
    action: "booking_check_out@1",
    appOptions: () => ({ ...pmsRoutes(), pmsOperationsCommandRepository: opsRepository }),
    input: (propertyId) => ({
      propertyId,
      guestBookingId: BOOKING,
      assignmentId: ASSIGNMENT,
      fulfilledAddonSelectionIds: [SELECTION],
      expectedVersion: "2026-12-01T08:00:00.000Z",
    }),
    commands: () => opsCommands,
  },
  {
    action: "booking_mark_paid@1",
    appOptions: () => ({ ...pmsRoutes(), pmsOperationsCommandRepository: opsRepository }),
    input: (propertyId) => ({
      propertyId,
      guestBookingId: BOOKING,
      settlementMethod: "cash",
      expectedBalanceAmount: "1545000.00",
      expectedCurrency: "IDR",
    }),
    commands: () => opsCommands,
  },
  {
    action: "booking_request_accept@1",
    appOptions: () => ({ ...pmsRoutes(), pmsOperationsCommandRepository: opsRepository }),
    input: (propertyId) => ({
      propertyId,
      guestBookingId: BOOKING,
      expectedAmount: "1545000.00",
      expectedCurrency: "IDR",
    }),
    commands: () => opsCommands,
  },
  {
    action: "booking_create@1",
    appOptions: () => ({ ...pmsRoutes(), pmsManualBookingCreate: { command: bookingPort } }),
    input: (propertyId) => ({
      propertyId,
      guest: { firstName: "Anna", lastName: "Keller", email: null },
      expectedPricingRevision: 3,
      directSource: "email",
      stays: [
        {
          roomId: ROOM,
          checkIn: "2026-12-12",
          checkOut: "2026-12-14",
          adults: 2,
          ratePlanId: "rp_flexible",
        },
      ],
      payment: { expectedMethod: "pay_at_property" },
    }),
    commands: () => bookingCommands,
  },
  {
    action: "booking_page_publish@1",
    appOptions: () => ({ bookingPublication: publicationRoutes() }),
    input: (propertyId) => ({
      propertyId,
      expectedActiveContentRevisionId: null,
      expectedSourceManifestHash: MANIFEST_HASH,
      expectedReadinessHash: READINESS_HASH,
    }),
    commands: () => publicationCommands,
  },
  {
    action: "promo_code_create@1",
    appOptions: () => ({ bookingPromoCodesRepository: promoRepository }),
    input: (propertyId) => ({
      propertyId,
      code: "WINTER15",
      discountType: "percentage",
      discountValue: "15",
      validUntil: inAMonth(),
      maxUses: 10,
    }),
    commands: () => promoCommands,
  },
  {
    action: "prices_change@1",
    appOptions: pricingRoutes,
    input: (propertyId) => ({
      propertyId,
      from: "2026-12-20",
      through: "2026-12-21",
      change: { kind: "percent", basisPoints: 1500 },
      rounding: "whole",
      expectedRevision: 7,
      planSha256: "a".repeat(64),
      priceCount: 2,
      minStayCount: 0,
      chargesStatement: true,
    }),
    commands: () => priceCommands,
    narrowing: () => priceCommands.at(-1)?.narrowing,
  },
  {
    action: "booking_confirmation_email_send@1",
    appOptions: () => ({ pmsConfirmationEmails: confirmationEmails }),
    input: (propertyId) => ({ propertyId, guestBookingId: BOOKING }),
    commands: () => confirmationCommands,
  },
  {
    action: "prices_set_initial@1",
    appOptions: pricingRoutes,
    input: (propertyId) => ({
      propertyId,
      roomTypeId: SETUP_ROOM_TYPE,
      pricePerNight: "120",
      freeCancellationDays: 7,
      expectedRevision: 0,
    }),
    commands: () => priceCommands,
    narrowing: () => priceCommands.at(-1)?.narrowing,
  },
  {
    action: "prices_change_undo@1",
    appOptions: pricingRoutes,
    input: (propertyId) => ({
      propertyId,
      baseRevision: 7,
      changeRevision: 8,
      chargesStatement: false,
    }),
    commands: () => priceCommands,
    narrowing: () => priceCommands.at(-1)?.narrowing,
  },
  threadFixture("thread_mark_done@1"),
  threadFixture("thread_follow_up@1", { followUpAt: "2026-12-02T09:00:00.000Z" }),
  threadFixture("thread_reopen@1"),
  {
    action: "inbox_reply_draft_save@1",
    appOptions: () => ({ ...pmsRoutes(), pmsInboxReplyDraftPort: draftPort }),
    input: (propertyId) => ({
      propertyId,
      threadId: THREAD,
      text: "Your airport pickup is booked for 13:30.",
      expectedThreadVersion: 4,
    }),
    commands: () => draftCommands,
  },
  {
    action: "inbox_message_send@1",
    appOptions: () => ({ ...pmsRoutes(), pmsInboxReplyPort: replyPort }),
    input: (propertyId) => ({
      propertyId,
      threadId: THREAD,
      text: "Early check-in at 11:00 is fine; your room will be ready then.",
      expectedThreadVersion: 4,
    }),
    commands: () => messageCommands,
    narrowing: () => messageCommands.at(-1)?.narrowing,
  },
  {
    action: "booking_change_accept@1",
    appOptions: () => ({ ...pmsRoutes(), bookingChangeRequestRepository: changeRequestRepository }),
    input: (propertyId) => ({ propertyId, bookingId: BOOKING, changeRequestId: CHANGE_REQUEST }),
    commands: () => changeDecisions,
  },
  {
    action: "booking_change_decline@1",
    appOptions: () => ({ ...pmsRoutes(), bookingChangeRequestRepository: changeRequestRepository }),
    input: (propertyId) => ({
      propertyId,
      bookingId: BOOKING,
      changeRequestId: CHANGE_REQUEST,
      reason: "We are fully booked on Mon 15 Dec.",
    }),
    commands: () => changeDecisions,
  },
  {
    action: "booking_extras_accept@1",
    appOptions: () => ({ ...pmsRoutes(), bookingChangeRequestRepository: changeRequestRepository }),
    input: (propertyId) => ({ propertyId, bookingId: BOOKING, requestId: EXTRAS_REQUEST }),
    commands: () => changeDecisions,
  },
  {
    action: "booking_extras_decline@1",
    appOptions: () => ({ ...pmsRoutes(), bookingChangeRequestRepository: changeRequestRepository }),
    input: (propertyId) => ({
      propertyId,
      bookingId: BOOKING,
      requestId: EXTRAS_REQUEST,
      reason: "No driver is free on Sat 12 Dec.",
    }),
    commands: () => changeDecisions,
  },
  {
    action: "booking_request_reject@1",
    appOptions: () => ({ ...pmsRoutes(), bookingHostActions: hostActions }),
    input: (propertyId) => ({
      propertyId,
      guestBookingId: BOOKING,
      previewId: PREVIEW,
      reason: "The room is closed for repairs.",
      guestMessage: "We are sorry: the room is closed for repairs on these dates.",
    }),
    commands: () => hostActionApplies,
  },
  {
    action: "booking_cancel@1",
    appOptions: () => ({ ...pmsRoutes(), bookingHostActions: hostActions }),
    input: (propertyId) => ({
      propertyId,
      guestBookingId: BOOKING,
      previewId: CANCEL_PREVIEW,
      cancellationKind: "property",
      reason: "Water damage in the room.",
      guestMessage: "We are very sorry: a water leak means we can't host you on these dates.",
    }),
    commands: () => hostActionApplies,
  },
  {
    action: "booking_dates_change@1",
    appOptions: () => ({ ...pmsRoutes(), bookingHostActions: hostActions }),
    input: (propertyId) => ({
      propertyId,
      guestBookingId: BOOKING,
      previewId: DATES_PREVIEW,
      checkIn: "2027-02-19",
      checkOut: "2027-02-22",
      reason: "Guest asked by phone to come a week later.",
    }),
    commands: () => hostActionApplies,
  },
  {
    action: "inbox_reply_draft_discard@1",
    appOptions: () => ({ ...pmsRoutes(), pmsInboxReplyDraftPort: draftPort }),
    input: (propertyId) => ({ propertyId, threadId: THREAD, draftId: DRAFT }),
    commands: () => draftCommands,
  },
  {
    action: "review_reply_draft_save@1",
    appOptions: () => ({ ...pmsRoutes(), pmsReviewRepository: reviewRepository }),
    input: (propertyId) => ({
      propertyId,
      reviewId: REVIEW,
      text: "Thank you for staying with us; breakfast now runs until 11.",
    }),
    commands: () => reviewDraftCommands,
  },
  {
    action: "review_reply_draft_discard@1",
    appOptions: () => ({ ...pmsRoutes(), pmsReviewRepository: reviewRepository }),
    input: (propertyId) => ({ propertyId, reviewId: REVIEW, draftId: DRAFT }),
    commands: () => reviewDraftCommands,
  },
  {
    action: "review_reply_publish@1",
    appOptions: () => ({ ...pmsRoutes(), pmsReviewRepository: reviewRepository }),
    input: (propertyId) => ({
      propertyId,
      reviewId: REVIEW,
      text: "Thank you for staying with us; breakfast now runs until 11.",
    }),
    commands: () => reviewPublishCommands,
  },
];
