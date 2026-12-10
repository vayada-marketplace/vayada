import type { PmsRoomClosureRepository } from "../domains/pmsRoomClosureCommandRepository.js";
import { aiChangeOperationId } from "./aiChangeRequest.js";
import { isGuestSendTextRefusal } from "../domains/guestSendText.js";
import { DEFAULT_FLEXIBLE_CANCELLATION_POLICY } from "../domains/pmsDefaultCancellationPolicy.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type {
  BookingAdditionalGuestCreateCommand,
  BookingAdditionalGuestDeleteCommand,
  BookingAdditionalGuestInput,
  BookingAdditionalGuestUpdateCommand,
  BookingGuestPii,
  BookingGuestPiiCommandMeta,
  BookingGuestPiiCommandResult,
  BookingGuestPiiDeleteResult,
  BookingGuestPiiPort,
  BookingGuestPiiProjection,
  BookingPrimaryGuestNationalityCorrectionCommand,
} from "@vayada/domain-booking";
import type {
  PmsInventoryPublicOfferProjectionPort,
  PublicBookabilityPublicationCommandPort,
} from "@vayada/domain-distribution";
import type { PmsRoomTypeRetirementImpact } from "@vayada/domain-pms";
import { type PropertyPlanReadModel } from "@vayada/domain-finance";
import type { PropertyPlanReadRepository } from "../domains/propertyPlanReadModel.js";
import {
  pmsLinkedInventoryGroupCommandResponse,
  type PmsLinkedInventoryGroupCommandRepository,
  type PmsLinkedInventoryGroupCommandResult,
} from "../domains/pmsLinkedInventoryGroupRepository.js";
import type { PmsRoomAssignmentSettingsPort } from "../domains/pmsRoomAssignmentSettings.js";
import type { SameDayBookingSettingsPort } from "../domains/sameDayBookingSettings.js";
import { pmsRoomOrderVersion } from "../domains/pmsRoomOrder.js";
import type {
  PmsRoomAssignmentOptimizationHistoryItem,
  PmsRoomAssignmentOptimizationHistoryPort,
} from "../domains/pmsRoomAssignmentOptimizationHistory.js";
import {
  isBookingAcceptanceMode,
  type BookingAcceptanceSettingsPort,
} from "../domains/bookingAcceptanceSettings.js";
import { HIDDEN_GUEST_CONTACT } from "../domains/bookingGuestContactAccess.js";
import {
  NATIVE_GUEST_INBOX_CONTRACT_VERSION,
  type PmsInboxAssistanceError,
  type PmsInboxAssistancePort,
  type PmsInboxAssistanceRequest,
  type PmsInboxEmailReplyRoute,
  type PmsInboxMarkReadPort,
  type PmsInboxMessage,
  type PmsInboxProviderActionError,
  type PmsInboxProviderActionPort,
  type PmsInboxQuickReply,
  type PmsInboxQuickReplyError,
  type PmsInboxQuickReplyPort,
  type PmsInboxReadError,
  type PmsInboxReadPort,
  type PmsInboxReplyPort,
  type PmsInboxStartDirectEmailError,
  type PmsInboxStartDirectEmailPort,
  type PmsInboxBookingConversationPort,
  type PmsInboxBookingConversationThread,
  type PmsInboxStaffCommandPort,
  type PmsInboxConciergePort,
  type PmsInboxThreadSummary,
  type PmsInboxTimelineItem,
  type PmsInboxTriageAction,
  type PmsInboxTriagePort,
} from "../domains/pmsInbox.js";
import type {
  PmsInboxReplyDraftError,
  PmsInboxReplyDraftPort,
} from "../domains/pmsInboxReplyDrafts.js";
import { IdempotencyKeyConflictError } from "../domains/retrySafeWrite.js";
import type {
  PmsCalendarDay,
  PmsJsonRecord,
  PmsLinkedInventoryGroup,
  PmsOperationsReadRepository,
  PmsOperationalReservation,
  PmsMoney,
  PmsReservationListFilters,
  PmsRoomBlockSummary,
  PmsRoom,
  PmsRoomType,
  PmsSourceFreshness,
} from "../domains/pmsOperationsReadModel.js";
import {
  authorityNarrowing,
  type PermissionKey,
  type RequestActor,
  type RequestContext,
  type ResourceRelationship,
} from "@vayada/backend-auth";
import { hasPermission, type PropertyAccessRepository } from "@vayada/backend-authorization";
import { enforceRoutePolicy, firstHeldPermission } from "./policy.js";
import { enforcePmsPropertyRoutePolicy } from "./pmsPropertyPolicy.js";

export const PMS_OPERATIONS_CONTRACT_VERSION = "pms-operations.v1" as const;

export type PmsOperationsContractVersion = typeof PMS_OPERATIONS_CONTRACT_VERSION;
export type {
  PmsCalendarDay,
  PmsOperationsReadRepository,
  PmsOperationalReservation,
  PmsRoomBlockSummary,
  PmsRoom,
  PmsRoomType,
} from "../domains/pmsOperationsReadModel.js";

export const PMS_RESERVATION_LIST_DEFAULT_LIMIT = 50;
export const PMS_RESERVATION_LIST_MIN_LIMIT = 1;
export const PMS_RESERVATION_LIST_MAX_LIMIT = 500;
export const PMS_RESERVATION_LIST_DEFAULT_OFFSET = 0;
export const PMS_CALENDAR_MAX_RANGE_DAYS = 370;

export type PmsRoomsResponse = {
  contractVersion: PmsOperationsContractVersion;
  propertyId: string;
  items: PmsRoom[];
  orderVersion: string;
  sourceFreshness: PmsSourceFreshness;
};

export type PmsRoomTypesResponse = {
  contractVersion: PmsOperationsContractVersion;
  propertyId: string;
  /** With Calendar read only, each room type comes as a PmsCalendarRoomType (VAY-2618). */
  items: PmsRoomType[] | PmsCalendarRoomType[];
  sourceFreshness: PmsSourceFreshness;
};

/** A room type for a caller who may read the Calendar but not Rooms & Rates (VAY-2618): what the
 * Calendar draws its rows with, picked field by field so no money or rate terms (base rate, rate
 * plans, rate rules), nor any field added later, reach that caller. */
export type PmsCalendarRoomType = Pick<
  PmsRoomType,
  | "roomTypeId"
  | "version"
  | "name"
  | "description"
  | "category"
  | "occupancyLimits"
  | "attributes"
  | "amenities"
  | "media"
  | "active"
  | "sortOrder"
  | "roomCount"
>;

function calendarRoomType(roomType: PmsRoomType): PmsCalendarRoomType {
  return {
    roomTypeId: roomType.roomTypeId,
    version: roomType.version,
    name: roomType.name,
    description: roomType.description,
    category: roomType.category,
    occupancyLimits: roomType.occupancyLimits,
    attributes: roomType.attributes,
    amenities: roomType.amenities,
    media: roomType.media,
    active: roomType.active,
    sortOrder: roomType.sortOrder,
    roomCount: roomType.roomCount,
  };
}

export type PmsLinkedInventoryGroupsResponse = {
  contractVersion: PmsOperationsContractVersion;
  propertyId: string;
  items: PmsLinkedInventoryGroup[];
  sourceFreshness: PmsSourceFreshness;
};

export type PmsRoomTypeDetailResponse = {
  contractVersion: PmsOperationsContractVersion;
  propertyId: string;
  item: PmsRoomType;
  sourceFreshness: PmsSourceFreshness;
};

export type PmsPropertyPlanResponse = {
  contractVersion: PmsOperationsContractVersion;
  propertyId: string;
  propertyPlan: PropertyPlanReadModel;
};

export type PmsCalendarResponse = {
  contractVersion: PmsOperationsContractVersion;
  propertyId: string;
  days: PmsCalendarDay[];
  sourceFreshness: PmsSourceFreshness;
};

export type PmsRoomBlocksResponse = {
  contractVersion: PmsOperationsContractVersion;
  propertyId: string;
  items: PmsRoomBlockSummary[];
  sourceFreshness: PmsSourceFreshness;
};

export type PmsReservationListResponse = {
  contractVersion: PmsOperationsContractVersion;
  propertyId: string;
  items: PmsOperationalReservation[];
  pagination: {
    total: number;
    limit: number;
    offset: number;
  };
  sourceFreshness: PmsSourceFreshness;
};

export type PmsReservationDetailResponse = {
  contractVersion: PmsOperationsContractVersion;
  propertyId: string;
  item: PmsOperationalReservationDetail;
  sourceFreshness: PmsSourceFreshness;
};

export type PmsOperationalReservationDetail = Omit<PmsOperationalReservation, "primaryGuest"> & {
  primaryGuest: PmsOperationalReservation["primaryGuest"] & {
    countryCodeRaw: string | null;
    countryCodeReviewRequired: boolean;
  };
  additionalGuests?: readonly BookingGuestPii[];
};

export type PmsAssignmentCommandAction = "assign" | "move" | "unassign" | "swap";
export type PmsAssignmentRatePolicy = "preserve" | "target_base";
export type PmsOperationsCommandSideEffect =
  | "calendar_refresh"
  | "ari_changed"
  | "distribution_refresh"
  | "guest_notification"
  | "audit_event";
export type PmsAssignmentCommandSideEffect = "calendar_refresh" | "ari_changed" | "audit_event";
export type PmsPrivateNoteSource = "pms" | "migration" | "system";
export type PmsCheckoutChargeStatus = "pending" | "paid" | "waived" | "void";

export type PmsCommandMeta = {
  contractVersion: PmsOperationsContractVersion;
  commandId: string;
  idempotencyKey: string;
  acceptedAt: string;
  sideEffects: PmsOperationsCommandSideEffect[];
  rearrangedBookingCount?: number;
};

export type PmsOperationsCommandAudit = {
  actor:
    | {
        kind: "user";
        userId: string;
        organizationId: string;
      }
    | { kind: "system"; service: "apps/api" };
  requestId: string;
  correlationId?: string;
  reason: string;
  requestedAt: string;
};

export type PmsPrivateNoteAuditMetadata = {
  source: PmsPrivateNoteSource;
  createdByUserId: string | null;
  createdByDisplayName: string;
  createdAt: string;
  editedByUserId: string | null;
  editedByDisplayName: string | null;
  editedAt: string | null;
  privacyScope: "internal";
};

export type PmsPrivateNote = {
  noteId: string;
  body: string;
  authorUserId: string | null;
  authorDisplayName: string;
  createdAt: string;
  auditMetadata: PmsPrivateNoteAuditMetadata;
};

export type PmsTemplateStep = {
  stepId: string;
  label: string;
  required: boolean;
  /** Check-in checklist: what the step asks and which input it shows. */
  prompt?: string;
  type?: "checkbox" | "text" | "amount";
  /** Check-out inspection: the two answer labels and the note hint. */
  okLabel?: string;
  negativeLabel?: string;
  notePrompt?: string;
};

export type PmsOperationalTemplateKind = "check_in_checklist" | "check_out_inspection";

export type PmsOperationalTemplate = {
  propertyId: string;
  templateKind: PmsOperationalTemplateKind;
  steps: PmsTemplateStep[];
  updatedByUserId: string | null;
  updatedAt: string | null;
};

export type PmsCheckoutCharge = {
  chargeId: string;
  propertyId: string;
  guestBookingId: string;
  assignmentId: string | null;
  label: string;
  amount: PmsMoney;
  originalAmount: PmsMoney;
  status: PmsCheckoutChargeStatus;
  createdByUserId: string | null;
  createdAt: string;
  settledAt: string | null;
  waivedAt: string | null;
  operationalOwnership: {
    owner: "pms";
    financeSettlementOwner: "finance";
    providerSettlement: false;
  };
};

export type PmsCheckOutRecord = {
  checkoutRecordId: string;
  propertyId: string;
  guestBookingId: string;
  assignmentId: string | null;
  completedByUserId: string | null;
  completedAt: string;
  inspectionResults: unknown[];
  chargesSettled: PmsCheckoutCharge[];
  pendingFlags: string[];
  checkoutNotes: string | null;
  financeHandoff: {
    financeSettlementOwner: "finance";
    providerSettlement: false;
    pendingChargeIds: string[];
    unsettledPaidChargeIds: string[];
  };
};

export type PmsAssignmentCommandRequest = {
  commandId: string;
  idempotencyKey: string;
  expectedVersion?: string;
  action?: PmsAssignmentCommandAction;
  assignmentId?: string;
  position?: number;
  roomId?: string | null;
  targetAssignmentId?: string;
  targetPosition?: number;
  ratePolicy?: PmsAssignmentRatePolicy;
  /** With target_base: the published Flexible offer the client quoted; the server prices exactly it. */
  targetRatePlanId?: string;
};

export type PmsPrivateNoteCreateRequest = {
  commandId: string;
  idempotencyKey: string;
  body: string;
};

export type PmsPrivateNoteDeleteRequest = {
  commandId: string;
  idempotencyKey: string;
  /**
   * Deletes the note only if it was last edited then (null: never edited), else 409
   * note_changed: an AI change's Undo never deletes a note a person edited since (VAY-2559).
   */
  expectedEditedAt?: string | null;
};

export type PmsPrivateNoteUpdateRequest = PmsPrivateNoteCreateRequest;

export type PmsAssignmentCommand = PmsAssignmentCommandRequest & {
  propertyId: string;
  guestBookingId: string;
  action: PmsAssignmentCommandAction;
};

export type PmsOperationalStatus = "assigned" | "checked_in" | "in_house" | "checked_out";

export type PmsOperationalStatusCommand = {
  propertyId: string;
  guestBookingId: string;
  commandId: string;
  idempotencyKey: string;
  expectedVersion?: string;
  status: PmsOperationalStatus;
  audit: PmsOperationsCommandAudit;
};

export type PmsCheckInCommand = {
  propertyId: string;
  guestBookingId: string;
  commandId: string;
  idempotencyKey: string;
  expectedVersion?: string;
  assignmentId?: string;
  stepResults: unknown[];
  pendingFlags: string[];
  audit: PmsOperationsCommandAudit;
};

/**
 * Takes a check-in back (VAY-2559: Undo of a check-in): the stay is assigned again and its check-in
 * record goes, only while it is still checked in as the check-in left it (expectedVersion).
 */
export type PmsCheckInReverseCommand = {
  propertyId: string;
  guestBookingId: string;
  commandId: string;
  idempotencyKey: string;
  expectedVersion: string;
  assignmentId?: string;
  reverse: "check_in";
  audit: PmsOperationsCommandAudit;
};

export type PmsNoShowCommand = {
  propertyId: string;
  guestBookingId: string;
  commandId: string;
  idempotencyKey: string;
  expectedVersion?: string;
  reason?: string;
  audit: PmsOperationsCommandAudit;
};

export type PmsManualCancellationCommand = {
  propertyId: string;
  guestBookingId: string;
  commandId: string;
  idempotencyKey: string;
  expectedVersion?: string;
  reason?: string;
  guestMessage?: string;
  accountingDate: string | null;
  retainedCharges: Array<{
    linePosition: number;
    stayDate: string;
    amount: PmsMoney;
  }>;
  audit: PmsOperationsCommandAudit;
};

export type PmsManualRefundCommand = {
  propertyId: string;
  guestBookingId: string;
  commandId: string;
  idempotencyKey: string;
  /**
   * The booking as the refund was read (VAY-2643): a room line's version, refused once any line
   * changed since (see the repository's refund version check).
   */
  expectedVersion: string;
  paymentEvidenceId: string;
  accountingDate: string;
  reason?: string;
  allocations: Array<{ evidenceId: string; amount: PmsMoney }>;
  audit: PmsOperationsCommandAudit;
};

export type PmsManualStayCorrectionCommand = {
  propertyId: string;
  guestBookingId: string;
  commandId: string;
  idempotencyKey: string;
  expectedVersion?: string;
  accountingDate: string;
  stays: Array<{
    assignmentId: string;
    position: number;
    roomId: string;
    checkIn: string;
    checkOut: string;
    nightly: Array<{
      stayDate: string;
      amount: PmsMoney | null;
      evidenceQuality: "exact" | "inferred" | "missing";
    }>;
  }>;
  audit: PmsOperationsCommandAudit;
};

export type PmsManualPriceCorrectionCommand = {
  propertyId: string;
  guestBookingId: string;
  commandId: string;
  idempotencyKey: string;
  expectedVersion?: string;
  accountingDate: string;
  reason?: string;
  pricing?:
    | {
        kind: "exact";
        nights: Array<{ targetEvidenceId: string; replacementAmount: PmsMoney }>;
      }
    | {
        kind: "equal_inferred";
        targetEvidenceIds: string[];
        replacementTotal: PmsMoney;
      };
  addOns?: Array<{ targetEvidenceId: string; replacementAmount: PmsMoney }>;
  audit: PmsOperationsCommandAudit;
};

/** How the hotel took a payment it records at the desk (VAY-2373, D2): nothing is charged online, and
 * card means the hotel's own terminal (Finance's manual_card, never Stripe's card). */
export const PMS_DESK_SETTLEMENT_METHODS = [
  "cash",
  "manual_card",
  "bank_transfer",
  "other",
] as const;
export type PmsDeskSettlementMethod = (typeof PMS_DESK_SETTLEMENT_METHODS)[number];

export type PmsBookingLifecycleCommand = {
  propertyId: string;
  guestBookingId: string;
  commandId: string;
  idempotencyKey: string;
  audit: PmsOperationsCommandAudit;
  /** Mark paid only: the method staff chose; without it the booking's own method is recorded. */
  settlementMethod?: PmsDeskSettlementMethod;
  /**
   * Mark paid only (VAY-2575): the caller holds the owner key (`pms.operations.manage`), so it may
   * confirm a booking-page bank transfer or PayPal payment. Without it, only money the desk took
   * itself (cash or the hotel's card terminal) is recorded on those bookings. Not part of the retry
   * fingerprint.
   */
  allowRemoteConfirmation?: boolean;
  /**
   * Mark paid only (VAY-2532 B2): the balance and its currency as the payment was read, both or
   * neither. Once either changed, nothing is recorded. An AI change always names them.
   */
  expectedBalanceAmount?: string;
  expectedCurrency?: string;
  /**
   * Accept only (VAY-2532 D1): what accepting the request charges as it was read, with
   * `expectedCurrency`, both or neither: a held card's amount, else the booking's total. Once it
   * changed, nothing is accepted. An AI change always names it.
   */
  expectedAmount?: string;
  /**
   * Mark paid only (VAY-2560): the AI change a person said Yes to, when vayada's executor runs it,
   * so the booking says "Made by AI · <name> said yes". Not part of the retry fingerprint.
   */
  aiOperationId?: string;
};

export type PmsCheckOutCommand = {
  propertyId: string;
  guestBookingId: string;
  commandId: string;
  idempotencyKey: string;
  expectedVersion?: string;
  assignmentId?: string;
  inspectionResults: unknown[];
  fulfilledAddonSelectionIds: string[];
  chargesSettled: string[];
  pendingFlags: string[];
  checkoutNotes?: string;
  audit: PmsOperationsCommandAudit;
};

export type PmsRoomTypeCreateCommand = {
  propertyId: string;
  commandId: string;
  idempotencyKey: string;
  initialSetupOnly?: boolean;
  name: string;
  description: string;
  category: string | null;
  occupancyLimits: Record<string, number>;
  attributes: Record<string, string | number | boolean | null>;
  amenities: string[];
  media: PmsRoomType["media"];
  baseRate: PmsMoney;
  nonRefundableRate: PmsMoney | null;
  flexibleCancellationPolicy?: PmsJsonRecord;
  operatingPeriods: PmsRoomTypeOperatingPeriod[];
  seasons: PmsRoomTypeSeason[];
  active: boolean;
  sortOrder: number;
  roomCount: number;
  audit: PmsOperationsCommandAudit;
};

export type PmsRoomTypeOperatingPeriod = {
  from: string;
  to: string;
};

export type PmsRoomTypeSeason = {
  name: string;
  tier: string | null;
  from: string;
  to: string;
  rate: PmsMoney;
  minStayNights: number;
  maxStayNights: number | null;
};

export type PmsRoomTypeUpdateCommand = {
  propertyId: string;
  roomTypeId: string;
  commandId: string;
  idempotencyKey: string;
  attributes: Record<string, string | number | boolean | null>;
  flexibleCancellationPolicy?: PmsJsonRecord;
  audit: PmsOperationsCommandAudit;
};

export type PmsRoomTypeDuplicateCommand = {
  propertyId: string;
  roomTypeId: string;
  commandId: string;
  idempotencyKey: string;
  expectedVersion: string;
  audit: PmsOperationsCommandAudit;
};

export type PmsRoomTypeRetireCommand = PmsRoomTypeDuplicateCommand;

export type PmsRoomBlockCreateCommand = {
  propertyId: string;
  commandId: string;
  idempotencyKey: string;
  roomTypeId: string;
  roomIds: string[];
  startsOn: string;
  endsOn: string;
  reason: string;
  audit: PmsOperationsCommandAudit;
};

export type PmsRoomBlockUpdateCommand = {
  propertyId: string;
  blockId: string;
  commandId: string;
  idempotencyKey: string;
  expectedVersion: string;
  startsOn?: string;
  endsOn?: string;
  reason?: string;
  audit: PmsOperationsCommandAudit;
};

export type PmsRoomBlockReleaseCommand = {
  propertyId: string;
  blockId: string;
  commandId: string;
  idempotencyKey: string;
  expectedVersion: string;
  audit: PmsOperationsCommandAudit;
};

/**
 * Releases several manual blocks of one room type in one go, each only at its version: all of
 * them or none (VAY-2559: Undo of a block made on several rooms at once).
 */
export type PmsRoomBlockReleaseManyCommand = {
  propertyId: string;
  blockIds: string[];
  /** The version of the block at the same place in blockIds. */
  expectedVersions: string[];
  commandId: string;
  idempotencyKey: string;
  audit: PmsOperationsCommandAudit;
};

export type PmsPrivateNoteCreateCommand = PmsPrivateNoteCreateRequest & {
  propertyId: string;
  guestBookingId: string;
  actorUserId: string;
  authorDisplayName: string;
};

export type PmsPrivateNoteDeleteCommand = PmsPrivateNoteDeleteRequest & {
  propertyId: string;
  guestBookingId: string;
  noteId: string;
  actorUserId: string;
};

export type PmsPrivateNoteUpdateCommand = PmsPrivateNoteUpdateRequest & {
  propertyId: string;
  guestBookingId: string;
  noteId: string;
  actorUserId: string;
  editorDisplayName: string;
};

export type PmsOperationalTemplateUpdateCommand = {
  propertyId: string;
  templateKind: PmsOperationalTemplateKind;
  commandId: string;
  idempotencyKey: string;
  steps: PmsTemplateStep[];
  actorUserId: string;
};

export type PmsCheckoutChargeCreateCommand = {
  propertyId: string;
  guestBookingId: string;
  commandId: string;
  idempotencyKey: string;
  assignmentId?: string;
  label: string;
  amountDecimal: string;
  currency: string;
  audit: PmsOperationsCommandAudit;
};

export type PmsCheckoutChargeMarkPaidCommand = {
  propertyId: string;
  guestBookingId: string;
  chargeId: string;
  commandId: string;
  idempotencyKey: string;
  audit: PmsOperationsCommandAudit;
};

export type PmsCheckoutChargeWaiveCommand = PmsCheckoutChargeMarkPaidCommand & {
  reason?: string;
  /**
   * VAY-2575: only holders of the owner key may waive a charge that is already paid, which undoes
   * money taken like a refund. Front desk waives open charges only. Not part of the retry fingerprint.
   */
  allowWaivePaid?: boolean;
};

export type PmsAssignmentCommandResponse = {
  contractVersion: PmsOperationsContractVersion;
  propertyId: string;
  reservation: PmsOperationalReservation;
  commandMeta: PmsCommandMeta;
};

export type PmsOperationsCommandResponse = PmsAssignmentCommandResponse;

export type PmsRoomTypeCommandResponse = {
  contractVersion: PmsOperationsContractVersion;
  propertyId: string;
  item: PmsRoomType;
  commandMeta: PmsCommandMeta;
};

export type PmsRoomBlockCommandResponse = {
  contractVersion: PmsOperationsContractVersion;
  propertyId: string;
  items: PmsRoomBlockSummary[];
  commandMeta: PmsCommandMeta;
};

export type PmsRoomOrderCommand = {
  propertyId: string;
  commandId: string;
  idempotencyKey: string;
  expectedVersion: string;
  orderedRoomIds: string[];
  audit: PmsOperationsCommandAudit;
};

export type PmsRoomOrderCommandResponse = {
  contractVersion: PmsOperationsContractVersion;
  propertyId: string;
  orderedRoomIds: string[];
  orderVersion: string;
  commandMeta: PmsCommandMeta;
};

export type PmsAdditionalGuestsResponse = {
  contractVersion: PmsOperationsContractVersion;
  propertyId: string;
  guestBookingId: string;
  items: readonly BookingGuestPii[];
};

export type PmsAdditionalGuestCommandResponse = {
  contractVersion: PmsOperationsContractVersion;
  propertyId: string;
  guestBookingId: string;
  additionalGuest: BookingGuestPii;
  reservation: PmsOperationalReservationDetail;
  commandMeta: BookingGuestPiiCommandMeta;
};

export type PmsAdditionalGuestDeleteResponse = {
  contractVersion: PmsOperationsContractVersion;
  propertyId: string;
  guestBookingId: string;
  guestId: string;
  reservation: PmsOperationalReservationDetail;
  commandMeta: BookingGuestPiiCommandMeta;
};

export type PmsPrimaryGuestNationalityCommandResponse = {
  contractVersion: PmsOperationsContractVersion;
  propertyId: string;
  guestBookingId: string;
  primaryGuest: BookingGuestPii;
  commandMeta: BookingGuestPiiCommandMeta;
};

export type PmsPrivateNotesResponse = {
  contractVersion: PmsOperationsContractVersion;
  propertyId: string;
  guestBookingId: string;
  items: PmsPrivateNote[];
};

export type PmsPrivateNoteCommandResponse = {
  contractVersion: PmsOperationsContractVersion;
  propertyId: string;
  guestBookingId: string;
  note: PmsPrivateNote;
  commandMeta: PmsCommandMeta;
};

export type PmsPrivateNoteDeleteResponse = {
  contractVersion: PmsOperationsContractVersion;
  propertyId: string;
  guestBookingId: string;
  noteId: string;
  commandMeta: PmsCommandMeta;
};

export type PmsOperationalTemplateResponse = {
  contractVersion: PmsOperationsContractVersion;
  propertyId: string;
  template: PmsOperationalTemplate;
};

export type PmsOperationalTemplateCommandResponse = PmsOperationalTemplateResponse & {
  commandMeta: PmsCommandMeta;
};

export type PmsCheckoutChargesResponse = {
  contractVersion: PmsOperationsContractVersion;
  propertyId: string;
  guestBookingId: string;
  items: PmsCheckoutCharge[];
};

export type PmsCheckoutChargeCommandResponse = {
  contractVersion: PmsOperationsContractVersion;
  propertyId: string;
  guestBookingId: string;
  charge: PmsCheckoutCharge;
  commandMeta: PmsCommandMeta;
};

export type PmsCheckOutCommandResponse = {
  contractVersion: PmsOperationsContractVersion;
  propertyId: string;
  guestBookingId: string;
  reservation: PmsOperationalReservation;
  checkout: PmsCheckOutRecord;
  charges: PmsCheckoutCharge[];
  commandMeta: PmsCommandMeta;
};

// prettier-ignore
export type PmsAssignmentCommandConflictCode =
  | "version_conflict"
  | "room_unavailable"
  | "assignment_conflict"
  | "target_base_unavailable"
  | "idempotency_conflict";

export type PmsAssignmentCommandResult =
  | {
      ok: true;
      reservation: PmsOperationalReservation;
      commandMeta: PmsCommandMeta;
      replayed?: boolean;
    }
  | {
      ok: false;
      statusCode: 404;
      code: "reservation_not_found";
      message: string;
    }
  | {
      ok: false;
      statusCode: 409;
      code: PmsAssignmentCommandConflictCode;
      message: string;
    };

export type PmsOperationalCommandResult =
  | {
      ok: true;
      reservation: PmsOperationalReservation;
      commandMeta: PmsCommandMeta;
      replayed?: boolean;
    }
  | {
      ok: false;
      statusCode: 400;
      code: "invalid_body" | "invalid_status_transition";
      message: string;
    }
  | {
      ok: false;
      statusCode: 403;
      code: "missing_permission";
      message: string;
    }
  | {
      ok: false;
      statusCode: 404;
      code: "reservation_not_found";
      message: string;
    }
  | {
      ok: false;
      statusCode: 409;
      code:
        | "version_conflict"
        | "idempotency_conflict"
        | "room_unavailable"
        | "bank_transfer_unavailable"
        // A check-in taken back after the stay is over (VAY-2559).
        | "stay_ended"
        // A stay correction that would move nights of a booking with extras (VAY-2434).
        | "stay_has_extras";
      message: string;
    };

export type PmsPrivateNoteCommandResult =
  | {
      ok: true;
      note: PmsPrivateNote;
      commandMeta: PmsCommandMeta;
      replayed?: boolean;
    }
  | {
      ok: false;
      statusCode: 404 | 409;
      code: "reservation_not_found" | "note_not_found" | "note_changed" | "idempotency_conflict";
      message: string;
    };

export type PmsPrivateNoteDeleteResult =
  | {
      ok: true;
      noteId: string;
      commandMeta: PmsCommandMeta;
      replayed?: boolean;
    }
  | {
      ok: false;
      statusCode: 404 | 409;
      code: "reservation_not_found" | "note_not_found" | "note_changed" | "idempotency_conflict";
      message: string;
    };

export type PmsOperationalTemplateCommandResult =
  | {
      ok: true;
      template: PmsOperationalTemplate;
      commandMeta: PmsCommandMeta;
    }
  | {
      ok: false;
      statusCode: 409;
      code: "idempotency_conflict";
      message: string;
    };

export type PmsCheckoutChargeCommandResult =
  | {
      ok: true;
      charge: PmsCheckoutCharge;
      commandMeta: PmsCommandMeta;
      replayed?: boolean;
    }
  | {
      ok: false;
      statusCode: 400;
      code: "invalid_body" | "invalid_status_transition";
      message: string;
    }
  | {
      ok: false;
      statusCode: 404;
      code: "reservation_not_found" | "charge_not_found";
      message: string;
    }
  | {
      ok: false;
      statusCode: 409;
      code: "idempotency_conflict";
      message: string;
    };

export type PmsCheckOutCommandResult =
  | {
      ok: true;
      reservation: PmsOperationalReservation;
      checkout: PmsCheckOutRecord;
      charges: PmsCheckoutCharge[];
      commandMeta: PmsCommandMeta;
      replayed?: boolean;
    }
  | {
      ok: false;
      statusCode: 400;
      code: "invalid_body" | "invalid_status_transition";
      message: string;
    }
  | {
      ok: false;
      statusCode: 404;
      code: "reservation_not_found" | "charge_not_found";
      message: string;
    }
  | {
      ok: false;
      statusCode: 409;
      code: "version_conflict" | "idempotency_conflict";
      message: string;
    };

export type PmsRoomTypeCommandResult =
  | {
      ok: true;
      roomType: PmsRoomType;
      commandMeta: PmsCommandMeta;
      replayed?: boolean;
    }
  | {
      ok: false;
      statusCode: 400;
      code: "invalid_body";
      message: string;
    }
  | {
      ok: false;
      statusCode: 404;
      code: "room_type_not_found";
      message: string;
    }
  | {
      ok: false;
      statusCode: 409;
      code: "idempotency_conflict" | "room_type_conflict" | "version_conflict";
      message: string;
    };

export type PmsRoomTypeRetireCommandResult =
  | {
      ok: true;
      impact: PmsRoomTypeRetirementImpact;
      commandMeta: PmsCommandMeta;
      replayed?: boolean;
    }
  | {
      ok: false;
      statusCode: 404;
      code: "room_type_not_found";
      message: string;
    }
  | {
      ok: false;
      statusCode: 409;
      code: "idempotency_conflict" | "version_conflict" | "room_type_retirement_blocked";
      message: string;
      impact?: PmsRoomTypeRetirementImpact;
    }
  | {
      // A Delete that does the cleanup is for the property's owner or operator (VAY-2132).
      ok: false;
      statusCode: 403;
      code: "room_type_delete_not_allowed";
      message: string;
    };

export type PmsRoomBlockCommandResult =
  | {
      ok: true;
      items: PmsRoomBlockSummary[];
      commandMeta: PmsCommandMeta;
      replayed?: boolean;
    }
  | {
      ok: false;
      statusCode: 404 | 409 | 500;
      code:
        | "room_block_not_found"
        | "room_block_conflict"
        | "version_conflict"
        | "idempotency_conflict"
        | "side_effect_failed";
      message: string;
    };

export type PmsRoomOrderCommandResult =
  | {
      ok: true;
      orderedRoomIds: string[];
      orderVersion: string;
      commandMeta: PmsCommandMeta;
      replayed?: boolean;
    }
  | {
      ok: false;
      statusCode: 409;
      code: "idempotency_conflict" | "room_order_conflict" | "version_conflict";
      message: string;
    };

export type PmsOperationsCommandRepository = {
  reorderRooms?(command: PmsRoomOrderCommand): Promise<PmsRoomOrderCommandResult>;
  createRoomBlocks?(command: PmsRoomBlockCreateCommand): Promise<PmsRoomBlockCommandResult>;
  updateRoomBlock?(command: PmsRoomBlockUpdateCommand): Promise<PmsRoomBlockCommandResult>;
  releaseRoomBlock?(command: PmsRoomBlockReleaseCommand): Promise<PmsRoomBlockCommandResult>;
  releaseRoomBlocks?(command: PmsRoomBlockReleaseManyCommand): Promise<PmsRoomBlockCommandResult>;
  updateRoomTypeLocation(command: PmsRoomTypeUpdateCommand): Promise<PmsRoomTypeCommandResult>;
  duplicateRoomType(command: PmsRoomTypeDuplicateCommand): Promise<PmsRoomTypeCommandResult>;
  inspectRoomTypeRetirement(
    propertyId: string,
    roomTypeId: string,
  ): Promise<PmsRoomTypeRetirementImpact | null>;
  retireRoomType(command: PmsRoomTypeRetireCommand): Promise<PmsRoomTypeRetireCommandResult>;
  executeAssignmentCommand(command: PmsAssignmentCommand): Promise<PmsAssignmentCommandResult>;
  executeOperationalStatusCommand(
    command: PmsOperationalStatusCommand,
  ): Promise<PmsOperationalCommandResult>;
  executeCheckInCommand(command: PmsCheckInCommand): Promise<PmsOperationalCommandResult>;
  reverseCheckIn?(command: PmsCheckInReverseCommand): Promise<PmsOperationalCommandResult>;
  executeNoShowCommand(command: PmsNoShowCommand): Promise<PmsOperationalCommandResult>;
  cancelManualBooking?(command: PmsManualCancellationCommand): Promise<PmsOperationalCommandResult>;
  refundManualBooking?(command: PmsManualRefundCommand): Promise<PmsOperationalCommandResult>;
  correctManualBookingStays?(
    command: PmsManualStayCorrectionCommand,
  ): Promise<PmsOperationalCommandResult>;
  correctManualBookingPrices?(
    command: PmsManualPriceCorrectionCommand,
  ): Promise<PmsOperationalCommandResult>;
  acceptBooking(command: PmsBookingLifecycleCommand): Promise<PmsOperationalCommandResult>;
  markBookingPaid(command: PmsBookingLifecycleCommand): Promise<PmsOperationalCommandResult>;
  listPrivateNotes(propertyId: string, guestBookingId: string): Promise<PmsPrivateNote[] | null>;
  createPrivateNote(command: PmsPrivateNoteCreateCommand): Promise<PmsPrivateNoteCommandResult>;
  updatePrivateNote(command: PmsPrivateNoteUpdateCommand): Promise<PmsPrivateNoteCommandResult>;
  deletePrivateNote(command: PmsPrivateNoteDeleteCommand): Promise<PmsPrivateNoteDeleteResult>;
  getOperationalTemplate(
    propertyId: string,
    templateKind: PmsOperationalTemplateKind,
  ): Promise<PmsOperationalTemplate>;
  updateOperationalTemplate(
    command: PmsOperationalTemplateUpdateCommand,
  ): Promise<PmsOperationalTemplateCommandResult>;
  listCheckoutCharges(
    propertyId: string,
    guestBookingId: string,
  ): Promise<PmsCheckoutCharge[] | null>;
  createCheckoutCharge(
    command: PmsCheckoutChargeCreateCommand,
  ): Promise<PmsCheckoutChargeCommandResult>;
  markCheckoutChargePaid(
    command: PmsCheckoutChargeMarkPaidCommand,
  ): Promise<PmsCheckoutChargeCommandResult>;
  waiveCheckoutCharge(
    command: PmsCheckoutChargeWaiveCommand,
  ): Promise<PmsCheckoutChargeCommandResult>;
  executeCheckOutCommand(command: PmsCheckOutCommand): Promise<PmsCheckOutCommandResult>;
  close?(): Promise<void>;
};

export type PmsOperationsRoutesOptions = {
  repository: PmsOperationsReadRepository;
  propertyAccessRepository?: PropertyAccessRepository;
  /** Rehearsal-only switch (VAY-810): true refuses desk-charge "paid". Off unless set (VAY-2573). */
  checkoutChargeMarkPaidFreezeEnabled?: boolean;
  commandRepository?: PmsOperationsCommandRepository;
  roomClosureRepository?: PmsRoomClosureRepository;
  linkedInventoryGroupCommandRepository?: PmsLinkedInventoryGroupCommandRepository;
  bookingGuestPiiPort?: BookingGuestPiiPort;
  inventoryPublicOfferProjector?: PmsInventoryPublicOfferProjectionPort;
  allowedOrigins?: string[];
  propertyPlanReadRepository?: PropertyPlanReadRepository;
  bookingAcceptanceSettings?: BookingAcceptanceSettingsPort;
  sameDayBookingSettings?: SameDayBookingSettingsPort;
  publicBookabilityPublisher?: PublicBookabilityPublicationCommandPort;
  roomAssignmentSettings?: PmsRoomAssignmentSettingsPort;
  roomAssignmentHistory?: PmsRoomAssignmentOptimizationHistoryPort;
  inboxAssistancePort?: PmsInboxAssistancePort;
  inboxReadPort?: PmsInboxReadPort;
  inboxMarkReadPort?: PmsInboxMarkReadPort;
  /** VAY-2496: "Take over" on a Concierge chat. */
  inboxConciergePort?: PmsInboxConciergePort;
  inboxProviderActionPort?: PmsInboxProviderActionPort;
  inboxQuickReplyPort?: PmsInboxQuickReplyPort;
  inboxReplyPort?: PmsInboxReplyPort;
  /** VAY-2527: a reply an AI app saved as a draft; a person sends or discards it. */
  inboxReplyDraftPort?: PmsInboxReplyDraftPort;
  inboxSendingEnabled?: boolean;
  inboxStartDirectEmailPort?: PmsInboxStartDirectEmailPort;
  inboxBookingConversationPort?: PmsInboxBookingConversationPort;
  inboxTriagePort?: PmsInboxTriagePort;
  inboxStaffCommandPort?: PmsInboxStaffCommandPort;
};

type PmsPropertyParams = {
  propertyId: string;
};

type PmsInboxThreadParams = PmsPropertyParams & { threadId: string };
type PmsInboxBookingParams = PmsPropertyParams & { bookingId: string };
type PmsInboxQuickReplyParams = PmsPropertyParams & { quickReplyId: string };

type PmsRoomTypeParams = PmsPropertyParams & {
  roomTypeId: string;
};

type PmsLinkedInventoryGroupParams = PmsPropertyParams & { groupId: string };

type PmsRoomBlockParams = PmsPropertyParams & {
  blockId: string;
};

type PmsReservationParams = PmsPropertyParams & {
  guestBookingId: string;
};

type PmsPrivateNoteParams = PmsReservationParams & {
  noteId: string;
};

type PmsAdditionalGuestParams = PmsReservationParams & {
  guestId: string;
};

type PmsCheckoutChargeParams = PmsReservationParams & {
  chargeId: string;
};

type PmsCalendarQuery = {
  from?: string;
  to?: string;
};

type PmsShuffleHistoryQuery = { limit?: string; cursor?: string };
type PmsInboxListQuery = {
  attentionState?: string;
  unread?: string;
  channel?: string;
  assignee?: string;
  search?: string;
  limit?: string;
  cursor?: string;
};
type PmsInboxDetailQuery = { messageLimit?: string; before?: string };

type PmsRoomBlocksQuery = {
  from?: string;
  to?: string;
};

type PmsReservationListQuery = {
  status?: string;
  arrivalFrom?: string;
  arrivalTo?: string;
  stayFrom?: string;
  stayTo?: string;
  search?: string;
  limit?: string;
  offset?: string;
};

type PmsCheckoutChargeMarkPaidBody = {
  commandId?: unknown;
  idempotencyKey?: unknown;
};

type PmsCheckoutChargeCommandBody = {
  commandId?: unknown;
  idempotencyKey?: unknown;
  assignmentId?: unknown;
  label?: unknown;
  amountDecimal?: unknown;
  amount?: unknown;
  currency?: unknown;
  reason?: unknown;
};

type PmsCheckOutCommandBody = {
  commandId?: unknown;
  idempotencyKey?: unknown;
  expectedVersion?: unknown;
  assignmentId?: unknown;
  inspectionResults?: unknown;
  fulfilledAddonSelectionIds?: unknown;
  chargesSettled?: unknown;
  pendingFlags?: unknown;
  checkoutNotes?: unknown;
};

export type PmsOperationsErrorCategory =
  | "authentication"
  | "authorization"
  | "validation"
  | "conflict"
  | "read_model"
  | "side_effect"
  | "not_found";

export type PmsOperationsErrorCode =
  | "unauthenticated"
  | "invalid_token"
  | "missing_permission"
  | "missing_entitlement"
  | "inactive_entitlement"
  | "missing_resource_access"
  | "invalid_query"
  | "invalid_cursor"
  | "validation_failed"
  | "invalid_body"
  | "invalid_date_range"
  | "invalid_status_transition"
  | "bank_transfer_unavailable"
  | "stay_ended"
  | "stay_has_extras"
  | "invalid_guest_pii"
  | "finance_bridge_required"
  | PmsAssignmentCommandConflictCode
  | "property_currency_conflict"
  | "room_order_conflict"
  | "room_type_conflict"
  | "room_type_retirement_blocked"
  | "group_not_found"
  | "revision_conflict"
  | "idempotency_conflict"
  | "linked_inventory_group_invalid"
  | "linked_inventory_name_conflict"
  | "linked_inventory_membership_conflict"
  | "linked_inventory_not_canonical"
  | "linked_inventory_overlap_conflict"
  | "read_model_unavailable"
  | "room_type_not_found"
  | "thread_not_found"
  | "thread_version_conflict"
  | "quick_reply_not_found"
  | "quick_reply_version_conflict"
  | "quick_reply_name_conflict"
  | "assistance_unavailable"
  | "provider_action_unavailable"
  | "inbox_sending_paused"
  | "direct_email_not_allowed"
  | "ota_conversation_not_allowed"
  | "attachment_not_found"
  | "attachment_too_large"
  | "unsupported_attachment_type"
  | "other_booking_details"
  | "ai_draft_waiting"
  | "message_contact"
  | "message_link_or_bank"
  | "ai_changes_only"
  | "delegation_refused"
  | "reply_draft_exists"
  | "reply_draft_not_found"
  | "reply_not_possible"
  | "room_block_not_found"
  | "room_block_conflict"
  | "side_effect_failed"
  | "reservation_not_found"
  | "primary_guest_not_found"
  | "additional_guest_not_found"
  | "note_not_found"
  | "note_changed"
  | "charge_not_found"
  | "property_not_found";

export type PmsOperationsError = {
  statusCode: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 422 | 500 | 503;
  code: PmsOperationsErrorCode;
  category: PmsOperationsErrorCategory;
  message: string;
  details?: Record<string, unknown>;
};

// prettier-ignore
type PmsOperationsAuthorizationErrorCode =
  | "missing_permission"
  | "missing_entitlement"
  | "inactive_entitlement"
  | "missing_resource_access";

export async function registerPmsOperationsRoutes(
  app: FastifyInstance,
  options: PmsOperationsRoutesOptions,
): Promise<void> {
  const { repository, commandRepository, bookingGuestPiiPort } = options;

  app.addHook("onClose", async () => {
    await repository.close?.();
    await commandRepository?.close?.();
    await options.roomClosureRepository?.dispose();
    await options.linkedInventoryGroupCommandRepository?.close();
    await bookingGuestPiiPort?.close?.();
    await options.propertyPlanReadRepository?.close?.();
    await options.roomAssignmentSettings?.close?.();
    await options.roomAssignmentHistory?.close?.();
    await options.inboxAssistancePort?.close?.();
    await options.inboxReadPort?.close?.();
    await options.inboxMarkReadPort?.close?.();
    await options.inboxProviderActionPort?.close?.();
    await options.inboxQuickReplyPort?.close?.();
    await options.inboxReplyPort?.close?.();
    await options.inboxStartDirectEmailPort?.close?.();
    await options.inboxBookingConversationPort?.close?.();
    await options.inboxTriagePort?.close?.();
    await options.inboxStaffCommandPort?.close?.();
    await options.sameDayBookingSettings?.close?.();
  });

  for (const path of [
    "/properties/:propertyId/rooms",
    "/properties/:propertyId/rooms/reorder",
    "/properties/:propertyId/room-types",
    "/properties/:propertyId/room-types/:roomTypeId",
    "/properties/:propertyId/room-types/:roomTypeId/duplicate",
    "/properties/:propertyId/room-types/:roomTypeId/retirement-impact",
    "/properties/:propertyId/room-types/:roomTypeId/closure-impact",
    "/properties/:propertyId/room-types/:roomTypeId/close",
    "/properties/:propertyId/linked-inventory-groups",
    "/properties/:propertyId/linked-inventory-groups/:groupId",
    "/properties/:propertyId/plan-limits",
    "/properties/:propertyId/calendar",
    "/properties/:propertyId/room-blocks",
    "/properties/:propertyId/room-blocks/:blockId",
    "/properties/:propertyId/room-blocks/release",
    "/properties/:propertyId/payment-settings",
    "/properties/:propertyId/calendar-settings",
    "/properties/:propertyId/calendar-shuffles",
    "/properties/:propertyId/booking-acceptance",
    "/properties/:propertyId/same-day-booking",
    "/properties/:propertyId/messaging/unread-count",
    "/properties/:propertyId/messaging/direct-bookings",
    "/properties/:propertyId/messaging/bookings/:bookingId/conversation",
    "/properties/:propertyId/messaging/threads",
    "/properties/:propertyId/messaging/threads/:threadId",
    "/properties/:propertyId/messaging/threads/:threadId/read",
    "/properties/:propertyId/messaging/threads/:threadId/concierge/take-over",
    "/properties/:propertyId/messaging/threads/:threadId/messages",
    "/properties/:propertyId/messaging/threads/:threadId/reply-draft",
    "/properties/:propertyId/messaging/threads/:threadId/reply-draft/discard",
    "/properties/:propertyId/messaging/threads/:threadId/done",
    "/properties/:propertyId/messaging/threads/:threadId/follow-up",
    "/properties/:propertyId/messaging/threads/:threadId/reopen",
    "/properties/:propertyId/messaging/threads/:threadId/assignment",
    "/properties/:propertyId/messaging/threads/:threadId/notes",
    "/properties/:propertyId/messaging/threads/:threadId/assist",
    "/properties/:propertyId/messaging/threads/:threadId/provider-actions/no-reply-needed",
    "/properties/:propertyId/messaging/threads/:threadId/provider-actions/close",
    "/properties/:propertyId/messaging/quick-replies",
    "/properties/:propertyId/messaging/quick-replies/:quickReplyId/update",
    "/properties/:propertyId/messaging/quick-replies/:quickReplyId/archive",
    "/properties/:propertyId/messaging/quick-replies/:quickReplyId/preview",
    "/properties/:propertyId/reservations",
    "/properties/:propertyId/reservations/:guestBookingId",
    "/properties/:propertyId/reservations/:guestBookingId/notes",
    "/properties/:propertyId/reservations/:guestBookingId/notes/:noteId",
    "/properties/:propertyId/reservations/:guestBookingId/additional-guests",
    "/properties/:propertyId/reservations/:guestBookingId/additional-guests/:guestId",
    "/properties/:propertyId/check-in-checklist",
    "/properties/:propertyId/check-out-inspection",
    "/properties/:propertyId/reservations/:guestBookingId/checkout-charges",
    "/properties/:propertyId/reservations/:guestBookingId/checkout-charges/:chargeId/mark-paid",
    "/properties/:propertyId/reservations/:guestBookingId/checkout-charges/:chargeId/waive",
    "/properties/:propertyId/reservations/:guestBookingId/checkout-charges/:chargeId/paid",
    "/properties/:propertyId/reservations/:guestBookingId/check-out",
    "/properties/:propertyId/reservations/:guestBookingId/assignments",
    "/properties/:propertyId/reservations/:guestBookingId/status",
    "/properties/:propertyId/reservations/:guestBookingId/check-in",
    "/properties/:propertyId/reservations/:guestBookingId/reverse-check-in",
    "/properties/:propertyId/reservations/:guestBookingId/accept",
    "/properties/:propertyId/reservations/:guestBookingId/mark-paid",
    "/properties/:propertyId/reservations/:guestBookingId/no-show",
    "/properties/:propertyId/reservations/:guestBookingId/cancel",
    "/properties/:propertyId/reservations/:guestBookingId/correct-stays",
    "/properties/:propertyId/reservations/:guestBookingId/correct-prices",
  ]) {
    app.options(path, async (request, reply) => {
      if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
        return sendPmsOperationsError(reply, {
          statusCode: 403,
          code: "missing_permission",
          category: "authorization",
          message: "PMS operations origin is not allowed.",
        });
      }
      return reply.code(204).send();
    });
  }

  app.get<{ Params: PmsPropertyParams }>(
    "/properties/:propertyId/plan-limits",
    async (request, reply) => {
      if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
        return sendPmsOperationsError(reply, {
          statusCode: 403,
          code: "missing_permission",
          category: "authorization",
          message: "PMS operations origin is not allowed.",
        });
      }
      const { propertyId } = request.params;
      if (
        !(await enforcePmsPropertyAccessPolicy(
          request,
          reply,
          propertyId,
          // The room-type form's photo limit (VAY-2617): Rooms & Rates read, or the owner key.
          firstHeldPermission(request, ["pms.rooms_rates.read", "pms.operations.read"]),
          options.propertyAccessRepository,
        ))
      )
        return reply;
      if (!options.propertyPlanReadRepository) {
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("Property plan read model is unavailable."),
        );
      }
      try {
        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          propertyPlan: await options.propertyPlanReadRepository.getPropertyPlan(propertyId),
        } satisfies PmsPropertyPlanResponse;
      } catch {
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("Property plan read model is unavailable."),
        );
      }
    },
  );

  if (options.linkedInventoryGroupCommandRepository) {
    app.post<{ Params: PmsPropertyParams; Body: unknown }>(
      "/properties/:propertyId/linked-inventory-groups",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, originNotAllowed());
        }
        const { propertyId } = request.params;
        // Linked inventory is Rooms & Rates work (VAY-2617), or the owner key.
        if (
          !enforcePmsOperationsManagePolicy(
            request,
            reply,
            propertyId,
            undefined,
            firstHeldPermission(request, ["pms.rooms_rates.manage", "pms.operations.manage"]),
          )
        )
          return reply;
        const command = toLinkedInventoryGroupPutCommand(propertyId, request);
        if ("error" in command) return sendPmsOperationsError(reply, command.error);
        const result = await options.linkedInventoryGroupCommandRepository!.create(command.value);
        if (!result.ok) return sendLinkedInventoryGroupCommandError(reply, result);
        return reply
          .code(201)
          .send(pmsLinkedInventoryGroupCommandResponse(propertyId, result.group));
      },
    );

    app.put<{ Params: PmsLinkedInventoryGroupParams; Body: unknown }>(
      "/properties/:propertyId/linked-inventory-groups/:groupId",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, originNotAllowed());
        }
        const { propertyId, groupId } = request.params;
        // Linked inventory is Rooms & Rates work (VAY-2617), or the owner key.
        if (
          !enforcePmsOperationsManagePolicy(
            request,
            reply,
            propertyId,
            undefined,
            firstHeldPermission(request, ["pms.rooms_rates.manage", "pms.operations.manage"]),
          )
        )
          return reply;
        const command = toLinkedInventoryGroupPutCommand(propertyId, request, groupId);
        if ("error" in command) return sendPmsOperationsError(reply, command.error);
        const result = await options.linkedInventoryGroupCommandRepository!.replace(command.value);
        if (!result.ok) return sendLinkedInventoryGroupCommandError(reply, result);
        return pmsLinkedInventoryGroupCommandResponse(propertyId, result.group);
      },
    );

    app.delete<{ Params: PmsLinkedInventoryGroupParams; Body: unknown }>(
      "/properties/:propertyId/linked-inventory-groups/:groupId",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, originNotAllowed());
        }
        const { propertyId, groupId } = request.params;
        // Linked inventory is Rooms & Rates work (VAY-2617), or the owner key.
        if (
          !enforcePmsOperationsManagePolicy(
            request,
            reply,
            propertyId,
            undefined,
            firstHeldPermission(request, ["pms.rooms_rates.manage", "pms.operations.manage"]),
          )
        )
          return reply;
        const command = toLinkedInventoryGroupDeleteCommand(propertyId, request, groupId);
        if ("error" in command) return sendPmsOperationsError(reply, command.error);
        const result = await options.linkedInventoryGroupCommandRepository!.delete(command.value);
        if (!result.ok) return sendLinkedInventoryGroupCommandError(reply, result);
        return pmsLinkedInventoryGroupCommandResponse(propertyId, null);
      },
    );
  }

  app.get<{ Params: PmsPropertyParams }>(
    "/properties/:propertyId/rooms",
    async (request, reply) => {
      if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
        return sendPmsOperationsError(reply, {
          statusCode: 403,
          code: "missing_permission",
          category: "authorization",
          message: "PMS operations origin is not allowed.",
        });
      }
      const { propertyId } = request.params;
      // VAY-2618: the Calendar draws a row per room, so Calendar read opens the room list too.
      const permission = firstHeldPermission(request, [
        "pms.room_status.read",
        "pms.calendar.read",
      ]);
      if (
        !(await enforcePmsPropertyAccessPolicy(
          request,
          reply,
          propertyId,
          permission,
          options.propertyAccessRepository,
        ))
      )
        return reply;

      try {
        const result = await repository.listRoomsByPropertyId(propertyId);
        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          items: result.items,
          orderVersion: pmsRoomOrderVersion(
            result.items.filter(({ status }) => status !== "retired").map(({ roomId }) => roomId),
          ),
          sourceFreshness: result.sourceFreshness ?? {},
        } satisfies PmsRoomsResponse;
      } catch {
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("PMS rooms read model is unavailable."),
        );
      }
    },
  );

  if (commandRepository?.reorderRooms) {
    app.patch<{ Params: PmsPropertyParams; Body: unknown }>(
      "/properties/:propertyId/rooms/reorder",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, originNotAllowed());
        }
        const { propertyId } = request.params;
        // Ordering rooms is Rooms & Rates work (VAY-2612).
        const permission = firstHeldPermission(request, [
          "pms.rooms_rates.manage",
          "pms.operations.manage",
        ]);
        if (!enforcePmsOperationsManagePolicy(request, reply, propertyId, undefined, permission))
          return reply;
        const command = toRoomOrderCommand(propertyId, request);
        if ("error" in command) return sendPmsOperationsError(reply, command.error);
        const result = await commandRepository.reorderRooms!(command.value);
        if (!result.ok) return sendPmsRoomOrderCommandError(reply, result);
        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          orderedRoomIds: result.orderedRoomIds,
          orderVersion: result.orderVersion,
          commandMeta: result.commandMeta,
        } satisfies PmsRoomOrderCommandResponse;
      },
    );
  }

  app.get<{ Params: PmsPropertyParams }>(
    "/properties/:propertyId/room-types",
    async (request, reply) => {
      if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
        return sendPmsOperationsError(reply, {
          statusCode: 403,
          code: "missing_permission",
          category: "authorization",
          message: "PMS operations origin is not allowed.",
        });
      }
      const { propertyId } = request.params;
      // VAY-2618: the Calendar groups its rows by room type, so Calendar read opens the list too, but
      // prices stay Rooms & Rates: without it each room type comes without its money and rate terms.
      const permission = firstHeldPermission(request, [
        "pms.rooms_rates.read",
        "pms.calendar.read",
      ]);
      if (
        !(await enforcePmsPropertyAccessPolicy(
          request,
          reply,
          propertyId,
          permission,
          options.propertyAccessRepository,
        ))
      )
        return reply;

      try {
        const result = await repository.listRoomTypesByPropertyId(propertyId);
        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          items:
            permission === "pms.rooms_rates.read"
              ? result.items
              : result.items.map(calendarRoomType),
          sourceFreshness: result.sourceFreshness ?? {},
        } satisfies PmsRoomTypesResponse;
      } catch {
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("PMS room types read model is unavailable."),
        );
      }
    },
  );

  app.get<{ Params: PmsRoomTypeParams }>(
    "/properties/:propertyId/room-types/:roomTypeId",
    async (request, reply) => {
      if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
        return sendPmsOperationsError(reply, {
          statusCode: 403,
          code: "missing_permission",
          category: "authorization",
          message: "PMS operations origin is not allowed.",
        });
      }
      const { propertyId, roomTypeId } = request.params;
      if (
        !(await enforcePmsPropertyAccessPolicy(
          request,
          reply,
          propertyId,
          "pms.rooms_rates.read",
          options.propertyAccessRepository,
        ))
      )
        return reply;

      try {
        const item = await repository.findRoomTypeById(propertyId, roomTypeId);
        if (!item) {
          return sendPmsOperationsError(reply, {
            statusCode: 404,
            code: "room_type_not_found",
            category: "not_found",
            message: "PMS room type not found.",
          });
        }

        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          item,
          sourceFreshness: {},
        } satisfies PmsRoomTypeDetailResponse;
      } catch {
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("PMS room types read model is unavailable."),
        );
      }
    },
  );

  app.get<{ Params: PmsPropertyParams }>(
    "/properties/:propertyId/linked-inventory-groups",
    async (request, reply) => {
      if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
        return sendPmsOperationsError(reply, originNotAllowed());
      }
      const { propertyId } = request.params;
      // The Rooms page shows which room types share inventory to anyone who can read it (VAY-2612).
      if (
        !(await enforcePmsPropertyAccessPolicy(
          request,
          reply,
          propertyId,
          "pms.rooms_rates.read",
          options.propertyAccessRepository,
        ))
      )
        return reply;
      if (!repository.listLinkedInventoryGroupsByPropertyId) {
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("PMS linked inventory read model is unavailable."),
        );
      }
      try {
        const result = await repository.listLinkedInventoryGroupsByPropertyId(propertyId);
        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          items: result.items,
          sourceFreshness: result.sourceFreshness ?? {},
        } satisfies PmsLinkedInventoryGroupsResponse;
      } catch {
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("PMS linked inventory read model is unavailable."),
        );
      }
    },
  );

  app.get<{ Params: PmsPropertyParams; Querystring: PmsCalendarQuery }>(
    "/properties/:propertyId/calendar",
    async (request, reply) => {
      if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
        return sendPmsOperationsError(reply, {
          statusCode: 403,
          code: "missing_permission",
          category: "authorization",
          message: "PMS operations origin is not allowed.",
        });
      }
      const { propertyId } = request.params;
      if (
        !(await enforcePmsPropertyAccessPolicy(
          request,
          reply,
          propertyId,
          "pms.calendar.read",
          options.propertyAccessRepository,
        ))
      )
        return reply;

      const range = toCalendarRange(request.query);
      if ("error" in range) return sendPmsOperationsError(reply, range.error);

      try {
        const result = await repository.listCalendarDaysByPropertyId(propertyId, range.value);
        const unbalanced = result.items.filter((day) => !hasBalancedCalendarCounts(day));
        const first = unbalanced[0];
        if (first) {
          // Counts only: a day's blocks and assignments can carry text the hotel typed.
          request.log.error(
            {
              propertyId,
              ...range.value,
              unbalancedDays: unbalanced.length,
              day: {
                stayDate: first.stayDate,
                roomTypeId: first.roomTypeId,
                status: first.status,
                totalCount: first.totalCount,
                assignedCount: first.assignedCount,
                occupiedCount: first.occupiedCount,
                blockedCount: first.blockedCount,
                availableCount: first.availableCount,
              },
            },
            "PMS calendar counts don't add up",
          );
          return sendPmsOperationsError(
            reply,
            readModelUnavailable("PMS calendar read model is unavailable."),
          );
        }

        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          days: result.items,
          sourceFreshness: result.sourceFreshness ?? {},
        } satisfies PmsCalendarResponse;
      } catch (error) {
        request.log.error({ err: error, propertyId, ...range.value }, "PMS calendar read failed");
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("PMS calendar read model is unavailable."),
        );
      }
    },
  );

  app.get<{ Params: PmsPropertyParams; Querystring: PmsRoomBlocksQuery }>(
    "/properties/:propertyId/room-blocks",
    async (request, reply) => {
      if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
        return sendPmsOperationsError(reply, {
          statusCode: 403,
          code: "missing_permission",
          category: "authorization",
          message: "PMS operations origin is not allowed.",
        });
      }
      const { propertyId } = request.params;
      if (
        !(await enforcePmsPropertyAccessPolicy(
          request,
          reply,
          propertyId,
          "pms.calendar.read",
          options.propertyAccessRepository,
        ))
      )
        return reply;

      const range = toOptionalDateRange(request.query);
      if ("error" in range) return sendPmsOperationsError(reply, range.error);

      try {
        const result = await repository.listRoomBlocksByPropertyId(propertyId, range.value);
        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          items: result.items,
          sourceFreshness: result.sourceFreshness ?? {},
        } satisfies PmsRoomBlocksResponse;
      } catch {
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("PMS room blocks read model is unavailable."),
        );
      }
    },
  );

  if (
    commandRepository?.createRoomBlocks &&
    commandRepository.updateRoomBlock &&
    commandRepository.releaseRoomBlock
  ) {
    app.post<{ Params: PmsPropertyParams; Body: unknown }>(
      "/properties/:propertyId/room-blocks",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, originNotAllowed());
        }
        const { propertyId } = request.params;
        if (
          !(await enforcePmsPropertyAccessPolicy(
            request,
            reply,
            propertyId,
            "pms.calendar.manage",
            options.propertyAccessRepository,
          ))
        )
          return reply;
        const command = toRoomBlockCreateCommand(propertyId, request);
        if ("error" in command) return sendPmsOperationsError(reply, command.error);
        const result = await commandRepository.createRoomBlocks!(command.value);
        if (!result.ok) return sendPmsRoomBlockCommandError(reply, result);
        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          items: result.items,
          commandMeta: result.commandMeta,
        } satisfies PmsRoomBlockCommandResponse;
      },
    );

    app.patch<{ Params: PmsRoomBlockParams; Body: unknown }>(
      "/properties/:propertyId/room-blocks/:blockId",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, originNotAllowed());
        }
        const { propertyId, blockId } = request.params;
        if (
          !(await enforcePmsPropertyAccessPolicy(
            request,
            reply,
            propertyId,
            "pms.calendar.manage",
            options.propertyAccessRepository,
          ))
        )
          return reply;
        const command = toRoomBlockUpdateCommand(propertyId, blockId, request);
        if ("error" in command) return sendPmsOperationsError(reply, command.error);
        const result = await commandRepository.updateRoomBlock!(command.value);
        if (!result.ok) return sendPmsRoomBlockCommandError(reply, result);
        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          items: result.items,
          commandMeta: result.commandMeta,
        } satisfies PmsRoomBlockCommandResponse;
      },
    );

    app.delete<{ Params: PmsRoomBlockParams; Body: unknown }>(
      "/properties/:propertyId/room-blocks/:blockId",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, originNotAllowed());
        }
        const { propertyId, blockId } = request.params;
        if (
          !(await enforcePmsPropertyAccessPolicy(
            request,
            reply,
            propertyId,
            "pms.calendar.manage",
            options.propertyAccessRepository,
          ))
        )
          return reply;
        const command = toRoomBlockReleaseCommand(propertyId, blockId, request);
        if ("error" in command) return sendPmsOperationsError(reply, command.error);
        const result = await commandRepository.releaseRoomBlock!(command.value);
        if (!result.ok) return sendPmsRoomBlockCommandError(reply, result);
        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          items: result.items,
          commandMeta: result.commandMeta,
        } satisfies PmsRoomBlockCommandResponse;
      },
    );
  }

  if (commandRepository?.releaseRoomBlocks) {
    // Several blocks of one room type, each at its version, in one transaction (VAY-2559).
    app.post<{ Params: PmsPropertyParams; Body: unknown }>(
      "/properties/:propertyId/room-blocks/release",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, originNotAllowed());
        }
        const { propertyId } = request.params;
        if (
          !(await enforcePmsPropertyAccessPolicy(
            request,
            reply,
            propertyId,
            "pms.calendar.manage",
            options.propertyAccessRepository,
          ))
        )
          return reply;
        const command = toRoomBlockReleaseManyCommand(propertyId, request);
        if ("error" in command) return sendPmsOperationsError(reply, command.error);
        const result = await commandRepository.releaseRoomBlocks!(command.value);
        if (!result.ok) return sendPmsRoomBlockCommandError(reply, result);
        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          items: result.items,
          commandMeta: result.commandMeta,
        } satisfies PmsRoomBlockCommandResponse;
      },
    );
  }

  app.get<{ Params: PmsPropertyParams }>(
    "/properties/:propertyId/same-day-booking",
    async (request, reply) => {
      if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? []))
        return sendPmsOperationsError(reply, originNotAllowed());
      const { propertyId } = request.params;
      if (
        !(await enforcePmsPropertyAccessPolicy(
          request,
          reply,
          propertyId,
          "pms.settings.read",
          options.propertyAccessRepository,
        ))
      )
        return reply;
      try {
        const result = await options.sameDayBookingSettings?.find(propertyId);
        return result
          ? sameDayBookingResponse(result)
          : sendPmsOperationsError(reply, propertyNotFound(propertyId));
      } catch {
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("Same-day booking settings are unavailable."),
        );
      }
    },
  );

  app.put<{ Params: PmsPropertyParams; Body: unknown }>(
    "/properties/:propertyId/same-day-booking",
    async (request, reply) => {
      if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? []))
        return sendPmsOperationsError(reply, originNotAllowed());
      const context = await enforcePmsPropertyAccessPolicy(
        request,
        reply,
        request.params.propertyId,
        "pms.settings.manage",
        options.propertyAccessRepository,
      );
      if (!context) return reply;
      const input = sameDayBookingInput(request.body);
      if (!input)
        return sendPmsOperationsError(
          reply,
          invalidBody(
            "Same-day booking settings require commandId, idempotencyKey, enabled, and a 30-minute cutoff or null.",
          ),
        );
      try {
        const result = await options.sameDayBookingSettings?.update(
          context,
          request.params.propertyId,
          input,
          "pms-web",
        );
        if (!result || (!result.ok && result.code === "property_not_found"))
          return sendPmsOperationsError(reply, propertyNotFound(request.params.propertyId));
        if (!result.ok)
          return sendPmsOperationsError(reply, {
            statusCode: 409,
            code: result.code,
            category: "conflict",
            message: "The idempotency key was already used for another settings update.",
          });
        return {
          ...sameDayBookingResponse(result.settings),
          replayed: result.replayed,
          channexOperationId: result.channexOperationId,
        };
      } catch (error) {
        request.log.error(
          { err: error, propertyId: request.params.propertyId },
          "Same-day booking settings update failed",
        );
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("Same-day booking settings could not be saved."),
        );
      }
    },
  );

  app.get<{ Params: PmsPropertyParams }>(
    "/properties/:propertyId/booking-acceptance",
    async (request, reply) => {
      if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
        return sendPmsOperationsError(reply, {
          statusCode: 403,
          code: "missing_permission",
          category: "authorization",
          message: "PMS operations origin is not allowed.",
        });
      }
      const { propertyId } = request.params;
      if (
        !(await enforcePmsPropertyAccessPolicy(
          request,
          reply,
          propertyId,
          "pms.settings.read",
          options.propertyAccessRepository,
        ))
      )
        return reply;
      try {
        const acceptanceMode =
          await options.bookingAcceptanceSettings?.findAcceptanceMode(propertyId);
        if (!acceptanceMode) {
          return sendPmsOperationsError(reply, {
            statusCode: 404,
            code: "property_not_found",
            category: "not_found",
            message: "Booking acceptance settings were not found.",
          });
        }
        return bookingAcceptanceResponse(propertyId, acceptanceMode);
      } catch {
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("Booking acceptance settings are unavailable."),
        );
      }
    },
  );

  app.put<{ Params: PmsPropertyParams; Body: unknown }>(
    "/properties/:propertyId/booking-acceptance",
    {
      onRequest: async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          sendPmsOperationsError(reply, originNotAllowed());
          return;
        }
        await enforcePmsPropertyAccessPolicy(
          request,
          reply,
          request.params.propertyId,
          "pms.settings.manage",
          options.propertyAccessRepository,
        );
      },
    },
    async (request, reply) => {
      const { propertyId } = request.params;
      const body = request.body;
      if (
        !body ||
        typeof body !== "object" ||
        Array.isArray(body) ||
        Object.keys(body).length !== 1 ||
        !isBookingAcceptanceMode((body as Record<string, unknown>)["acceptanceMode"])
      ) {
        return sendPmsOperationsError(
          reply,
          invalidBody("acceptanceMode must be either instant or request."),
        );
      }
      try {
        const acceptanceMode = await options.bookingAcceptanceSettings?.updateAcceptanceMode(
          propertyId,
          (body as { acceptanceMode: "instant" | "request" }).acceptanceMode,
        );
        if (!acceptanceMode) {
          return sendPmsOperationsError(reply, {
            statusCode: 404,
            code: "property_not_found",
            category: "not_found",
            message: "Booking acceptance settings were not found.",
          });
        }
        await options.publicBookabilityPublisher?.publish({ propertyId });
        return bookingAcceptanceResponse(propertyId, acceptanceMode);
      } catch (error) {
        request.log.error({ err: error, propertyId }, "Booking acceptance settings update failed");
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("Booking acceptance settings could not be saved."),
        );
      }
    },
  );

  app.get<{ Params: PmsPropertyParams }>(
    "/properties/:propertyId/calendar-settings",
    async (request, reply) => {
      if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
        return sendPmsOperationsError(reply, {
          statusCode: 403,
          code: "missing_permission",
          category: "authorization",
          message: "PMS operations origin is not allowed.",
        });
      }
      const { propertyId } = request.params;
      if (
        !(await enforcePmsPropertyAccessPolicy(
          request,
          reply,
          propertyId,
          "pms.settings.read",
          options.propertyAccessRepository,
          ["owner", "operator"],
        ))
      )
        return reply;
      if (!options.roomAssignmentSettings)
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("PMS calendar settings read model is unavailable."),
        );
      try {
        const settings = await options.roomAssignmentSettings.find(propertyId);
        return settings
          ? { contractVersion: PMS_OPERATIONS_CONTRACT_VERSION, ...settings }
          : sendPmsOperationsError(reply, propertyNotFound(propertyId));
      } catch {
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("PMS calendar settings read model is unavailable."),
        );
      }
    },
  );

  app.patch<{ Params: PmsPropertyParams; Body: unknown }>(
    "/properties/:propertyId/calendar-settings",
    {
      onRequest: async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          sendPmsOperationsError(reply, originNotAllowed());
          return;
        }
        await enforcePmsPropertyAccessPolicy(
          request,
          reply,
          request.params.propertyId,
          "pms.settings.manage",
          options.propertyAccessRepository,
          ["owner", "operator"],
        );
      },
    },
    async (request, reply) => {
      const { propertyId } = request.params;
      if (!options.roomAssignmentSettings)
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("PMS calendar settings write model is unavailable."),
        );
      const body = request.body as Record<string, unknown> | null;
      if (
        !body ||
        Array.isArray(body) ||
        Object.keys(body).length !== 1 ||
        typeof body["autoRearrangeEnabled"] !== "boolean"
      )
        return sendPmsOperationsError(
          reply,
          invalidBody("autoRearrangeEnabled must be a boolean."),
        );
      try {
        const settings = await options.roomAssignmentSettings.update(
          propertyId,
          body["autoRearrangeEnabled"],
        );
        return settings
          ? { contractVersion: PMS_OPERATIONS_CONTRACT_VERSION, ...settings }
          : sendPmsOperationsError(reply, propertyNotFound(propertyId));
      } catch {
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("PMS calendar settings write model is unavailable."),
        );
      }
    },
  );

  app.get<{ Params: PmsPropertyParams; Querystring: PmsShuffleHistoryQuery }>(
    "/properties/:propertyId/calendar-shuffles",
    async (request, reply) => {
      if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? []))
        return sendPmsOperationsError(reply, missingOriginPermission());
      const { propertyId } = request.params;
      if (
        !(await enforcePmsPropertyAccessPolicy(
          request,
          reply,
          propertyId,
          "pms.calendar.read",
          options.propertyAccessRepository,
          ["owner", "operator"],
        ))
      )
        return reply;
      if (!options.roomAssignmentHistory)
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("PMS room shuffle history is unavailable."),
        );
      const page = shuffleHistoryPage(request.query);
      if ("error" in page) return sendPmsOperationsError(reply, page.error);
      try {
        const result = await options.roomAssignmentHistory.list(propertyId, page.value);
        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          items: result.items,
          nextCursor: result.nextCursor ? encodeShuffleCursor(result.nextCursor) : null,
        } satisfies {
          contractVersion: PmsOperationsContractVersion;
          propertyId: string;
          items: readonly PmsRoomAssignmentOptimizationHistoryItem[];
          nextCursor: string | null;
        };
      } catch {
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("PMS room shuffle history is unavailable."),
        );
      }
    },
  );

  app.get<{ Params: PmsPropertyParams }>(
    "/properties/:propertyId/messaging/unread-count",
    async (request, reply) => {
      if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
        return sendPmsOperationsError(reply, {
          statusCode: 403,
          code: "missing_permission",
          category: "authorization",
          message: "PMS operations origin is not allowed.",
        });
      }
      const { propertyId } = request.params;
      if (
        !(await enforcePmsPropertyAccessPolicy(
          request,
          reply,
          propertyId,
          "pms.inbox.read",
          options.propertyAccessRepository,
        ))
      )
        return reply;
      if (!options.inboxReadPort)
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("PMS messaging unread count read model is unavailable."),
        );
      try {
        const count = await options.inboxReadPort.unreadCount(propertyId);
        if (count.propertyId !== propertyId) throw new Error("Inbox unread scope mismatch");
        return { contractVersion: NATIVE_GUEST_INBOX_CONTRACT_VERSION, ...count };
      } catch {
        request.log.error("PMS Inbox unread count failed");
        return sendPmsOperationsError(reply, readModelUnavailable("PMS Inbox is unavailable."));
      }
    },
  );

  app.get<{ Params: PmsPropertyParams; Querystring: PmsInboxListQuery }>(
    "/properties/:propertyId/messaging/threads",
    async (request, reply) => {
      if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? []))
        return sendPmsOperationsError(reply, missingOriginPermission());
      const { propertyId } = request.params;
      const context = await enforcePmsPropertyAccessPolicy(
        request,
        reply,
        propertyId,
        "pms.inbox.read",
        options.propertyAccessRepository,
      );
      if (!context) return reply;
      if (!options.inboxReadPort)
        return sendPmsOperationsError(reply, readModelUnavailable("PMS Inbox is unavailable."));
      const query = parseInboxListQuery(request.query);
      if ("error" in query) return sendPmsOperationsError(reply, query.error);
      const canReadGuestContact = hasPermission(context, "pms.guest_contact.read");
      try {
        const result = await options.inboxReadPort.listThreads({
          propertyId,
          actorMembershipId: context.membership.membershipId,
          canReadGuestContact,
          ...query.value,
        });
        if (!result.ok) return sendInboxReadError(reply, result.error);
        if (
          result.value.propertyId !== propertyId ||
          result.value.items.some((item) => item.propertyId !== propertyId)
        )
          throw new Error("Inbox list scope mismatch");
        return {
          contractVersion: NATIVE_GUEST_INBOX_CONTRACT_VERSION,
          items: result.value.items.map((item) =>
            redactInboxGuestContact(item.thread, canReadGuestContact),
          ),
          nextCursor: result.value.nextCursor,
        };
      } catch {
        request.log.error("PMS Inbox thread list failed");
        return sendPmsOperationsError(reply, readModelUnavailable("PMS Inbox is unavailable."));
      }
    },
  );

  app.get<{ Params: PmsPropertyParams }>(
    "/properties/:propertyId/messaging/direct-bookings",
    { onRequest: inboxStaffCommandAuthorization(options) },
    async (request, reply) => {
      const { propertyId } = request.params;
      if (!options.inboxReadPort?.listDirectBookings)
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("PMS Inbox direct-booking chooser is unavailable."),
        );
      try {
        const result = await options.inboxReadPort.listDirectBookings(propertyId);
        if (
          result.propertyId !== propertyId ||
          result.items.some((item) => item.propertyId !== propertyId)
        ) {
          throw new Error("Inbox direct-booking scope mismatch");
        }
        return {
          contractVersion: NATIVE_GUEST_INBOX_CONTRACT_VERSION,
          propertyId,
          items: result.items.map(({ propertyId: _propertyId, ...item }) => item),
        };
      } catch {
        request.log.error("PMS Inbox direct-booking chooser failed");
        return sendPmsOperationsError(reply, readModelUnavailable("PMS Inbox is unavailable."));
      }
    },
  );

  app.post<{ Params: PmsPropertyParams; Body: unknown }>(
    "/properties/:propertyId/messaging/threads",
    { onRequest: inboxStaffCommandAuthorization(options) },
    async (request, reply) => {
      const input = parseInboxStartDirectEmail(request);
      if ("error" in input) return sendPmsOperationsError(reply, input.error);
      if (!options.inboxStartDirectEmailPort)
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("PMS Inbox direct-email commands are unavailable."),
        );
      const { propertyId } = request.params;
      try {
        const result = await options.inboxStartDirectEmailPort.start({
          propertyId,
          bookingId: input.value.bookingId,
          ...inboxCommandActor(request.authContext!),
          idempotencyKey: input.value.idempotencyKey,
        });
        if (!result.ok) return sendInboxStartDirectEmailError(reply, result.error);
        if (!validInboxStartDirectEmail(result.value, propertyId, input.value.bookingId))
          throw new Error("Inbox direct-email scope mismatch");
        return reply.code(result.value.created ? 201 : 200).send({
          contractVersion: NATIVE_GUEST_INBOX_CONTRACT_VERSION,
          propertyId: result.value.propertyId,
          bookingId: result.value.bookingId,
          created: result.value.created,
          thread: {
            id: result.value.thread.id,
            source: result.value.thread.source,
            sourceThreadId: result.value.thread.sourceThreadId,
            attentionState: result.value.thread.attentionState,
            channel: result.value.thread.channel,
            version: result.value.thread.version,
            activityAt: result.value.thread.activityAt,
            replyRoute: {
              state: result.value.thread.replyRoute.state,
              channel: result.value.thread.replyRoute.channel,
              providerChannel: result.value.thread.replyRoute.providerChannel,
              reasonCode: result.value.thread.replyRoute.reasonCode,
            },
          },
        });
      } catch {
        request.log.error("PMS Inbox direct-email command failed");
        return sendPmsOperationsError(reply, readModelUnavailable("PMS Inbox is unavailable."));
      }
    },
  );

  // VAY-2605 (decision 263): the booking page's "Message guest" on Booking.com and Airbnb bookings.
  app.get<{ Params: PmsInboxBookingParams }>(
    "/properties/:propertyId/messaging/bookings/:bookingId/conversation",
    async (request, reply) => {
      if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? []))
        return sendPmsOperationsError(reply, missingOriginPermission());
      const { propertyId, bookingId } = request.params;
      if (
        !(await enforcePmsPropertyAccessPolicy(
          request,
          reply,
          propertyId,
          "pms.inbox.read",
          options.propertyAccessRepository,
        ))
      )
        return reply;
      if (!isUuid(bookingId))
        return sendPmsOperationsError(reply, invalidInboxStaffCommand("Booking id is invalid."));
      if (!options.inboxBookingConversationPort)
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("PMS Inbox booking conversations are unavailable."),
        );
      try {
        const conversation = await options.inboxBookingConversationPort.find({
          propertyId,
          bookingId,
        });
        if (
          conversation &&
          (conversation.propertyId !== propertyId || conversation.bookingId !== bookingId)
        )
          throw new Error("Inbox booking conversation scope mismatch");
        return {
          contractVersion: NATIVE_GUEST_INBOX_CONTRACT_VERSION,
          propertyId,
          bookingId,
          conversation: conversation
            ? {
                providerChannel: conversation.providerChannel,
                canStart: conversation.canStart,
                thread: inboxBookingConversationThread(conversation.thread),
              }
            : null,
        };
      } catch {
        request.log.error("PMS Inbox booking conversation read failed");
        return sendPmsOperationsError(reply, readModelUnavailable("PMS Inbox is unavailable."));
      }
    },
  );

  app.post<{ Params: PmsInboxBookingParams }>(
    "/properties/:propertyId/messaging/bookings/:bookingId/conversation",
    { onRequest: inboxStaffCommandAuthorization(options) },
    async (request, reply) => {
      const { propertyId, bookingId } = request.params;
      if (!isUuid(bookingId))
        return sendPmsOperationsError(reply, invalidInboxStaffCommand("Booking id is invalid."));
      if (!options.inboxBookingConversationPort)
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("PMS Inbox booking conversations are unavailable."),
        );
      try {
        const result = await options.inboxBookingConversationPort.start({
          propertyId,
          bookingId,
          ...inboxCommandActor(request.authContext!),
        });
        if (!result.ok)
          return sendPmsOperationsError(reply, {
            statusCode: 409,
            code: result.error.code,
            category: "conflict",
            message: result.error.message,
          });
        if (result.value.propertyId !== propertyId || result.value.bookingId !== bookingId)
          throw new Error("Inbox booking conversation scope mismatch");
        return reply.code(result.value.created ? 201 : 200).send({
          contractVersion: NATIVE_GUEST_INBOX_CONTRACT_VERSION,
          propertyId,
          bookingId,
          created: result.value.created,
          thread: inboxBookingConversationThread(result.value.thread),
        });
      } catch {
        request.log.error("PMS Inbox booking conversation start failed");
        return sendPmsOperationsError(reply, readModelUnavailable("PMS Inbox is unavailable."));
      }
    },
  );

  app.get<{ Params: PmsInboxThreadParams; Querystring: PmsInboxDetailQuery }>(
    "/properties/:propertyId/messaging/threads/:threadId",
    async (request, reply) => {
      if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? []))
        return sendPmsOperationsError(reply, missingOriginPermission());
      const { propertyId, threadId } = request.params;
      const context = await enforcePmsPropertyAccessPolicy(
        request,
        reply,
        propertyId,
        "pms.inbox.read",
        options.propertyAccessRepository,
      );
      if (!context) return reply;
      const query = parseInboxDetailQuery(request.query);
      if ("error" in query) return sendPmsOperationsError(reply, query.error);
      if (!options.inboxReadPort)
        return sendPmsOperationsError(reply, readModelUnavailable("PMS Inbox is unavailable."));
      const canReadGuestContact = hasPermission(context, "pms.guest_contact.read");
      try {
        const result = await options.inboxReadPort.getThread({
          propertyId,
          threadId,
          canReadGuestContact,
          ...query.value,
        });
        if (!result.ok) return sendInboxReadError(reply, result.error);
        if (
          result.value.propertyId !== propertyId ||
          result.value.thread.id !== threadId ||
          result.value.timeline.some(
            (item) =>
              item.propertyId !== propertyId ||
              item.threadId !== threadId ||
              hasUnsafeInboxAttachment(item.item),
          )
        )
          throw new Error("Inbox detail scope mismatch");
        // VAY-2527: the reply an AI app saved as a draft here, if one waits. The conversation shows
        // without it when it can't be read; sending still checks it.
        const replyDraft = await (
          options.inboxReplyDraftPort?.find(propertyId, threadId) ?? Promise.resolve(null)
        ).catch(() => {
          request.log.error("PMS Inbox reply draft read failed");
          return null;
        });
        return {
          contractVersion: NATIVE_GUEST_INBOX_CONTRACT_VERSION,
          thread: redactInboxGuestContact(result.value.thread, canReadGuestContact),
          replyDraft,
          availableProviderActions:
            options.inboxSendingEnabled === false ? [] : result.value.availableProviderActions,
          providerActions: result.value.providerActions ?? [],
          inquiryPreapproval:
            options.inboxSendingEnabled === false
              ? null
              : (result.value.inquiryPreapproval ?? null),
          timeline: result.value.timeline.map((item) => item.item),
          previousCursor: result.value.previousCursor,
        };
      } catch {
        request.log.error("PMS Inbox thread detail failed");
        return sendPmsOperationsError(reply, readModelUnavailable("PMS Inbox is unavailable."));
      }
    },
  );

  app.get<{ Params: PmsPropertyParams }>(
    "/properties/:propertyId/messaging/quick-replies",
    { onRequest: inboxStaffCommandAuthorization(options) },
    async (request, reply) => {
      const { propertyId } = request.params;
      if (!options.inboxQuickReplyPort)
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("PMS Inbox quick replies are unavailable."),
        );
      try {
        const items = await options.inboxQuickReplyPort.list({ propertyId });
        if (items.some((item) => !validInboxQuickReply(item, propertyId)))
          throw new Error("Inbox quick-reply scope mismatch");
        return {
          contractVersion: NATIVE_GUEST_INBOX_CONTRACT_VERSION,
          propertyId,
          items: items.map(publicInboxQuickReply),
        };
      } catch {
        request.log.error("PMS Inbox quick-reply list failed");
        return sendPmsOperationsError(reply, readModelUnavailable("PMS Inbox is unavailable."));
      }
    },
  );

  app.post<{ Params: PmsPropertyParams; Body: unknown }>(
    "/properties/:propertyId/messaging/quick-replies",
    { onRequest: inboxStaffCommandAuthorization(options) },
    async (request, reply) => {
      const input = parseInboxQuickReplyCreate(request);
      if ("error" in input) return sendPmsOperationsError(reply, input.error);
      if (!options.inboxQuickReplyPort)
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("PMS Inbox quick replies are unavailable."),
        );
      const { propertyId } = request.params;
      const context = request.authContext!;
      try {
        const result = await options.inboxQuickReplyPort.create({
          propertyId,
          ...inboxCommandActor(context),
          ...input.value,
        });
        if (!result.ok) return sendInboxQuickReplyError(reply, result.error);
        if (
          result.value.propertyId !== propertyId ||
          !validInboxQuickReply(result.value.quickReply, propertyId) ||
          result.value.quickReply.version !== 1
        )
          throw new Error("Inbox quick-reply create scope mismatch");
        return reply.code(201).send({
          contractVersion: NATIVE_GUEST_INBOX_CONTRACT_VERSION,
          propertyId,
          quickReply: publicInboxQuickReply(result.value.quickReply),
        });
      } catch {
        request.log.error("PMS Inbox quick-reply create failed");
        return sendPmsOperationsError(reply, readModelUnavailable("PMS Inbox is unavailable."));
      }
    },
  );

  app.post<{ Params: PmsInboxQuickReplyParams; Body: unknown }>(
    "/properties/:propertyId/messaging/quick-replies/:quickReplyId/update",
    { onRequest: inboxStaffCommandAuthorization(options) },
    async (request, reply) => {
      const input = parseInboxQuickReplyUpdate(request);
      if ("error" in input) return sendPmsOperationsError(reply, input.error);
      if (!options.inboxQuickReplyPort)
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("PMS Inbox quick replies are unavailable."),
        );
      const { propertyId, quickReplyId } = request.params;
      const context = request.authContext!;
      try {
        const result = await options.inboxQuickReplyPort.update({
          propertyId,
          quickReplyId,
          ...inboxCommandActor(context),
          ...input.value,
        });
        if (!result.ok) return sendInboxQuickReplyError(reply, result.error);
        if (
          result.value.propertyId !== propertyId ||
          result.value.quickReply.id !== quickReplyId ||
          !validInboxQuickReply(result.value.quickReply, propertyId) ||
          result.value.quickReply.version !== input.value.expectedVersion + 1
        )
          throw new Error("Inbox quick-reply update scope mismatch");
        return {
          contractVersion: NATIVE_GUEST_INBOX_CONTRACT_VERSION,
          propertyId,
          quickReply: publicInboxQuickReply(result.value.quickReply),
        };
      } catch {
        request.log.error("PMS Inbox quick-reply update failed");
        return sendPmsOperationsError(reply, readModelUnavailable("PMS Inbox is unavailable."));
      }
    },
  );

  app.post<{ Params: PmsInboxQuickReplyParams; Body: unknown }>(
    "/properties/:propertyId/messaging/quick-replies/:quickReplyId/archive",
    { onRequest: inboxStaffCommandAuthorization(options) },
    async (request, reply) => {
      const input = parseInboxQuickReplyVersionedCommand(request);
      if ("error" in input) return sendPmsOperationsError(reply, input.error);
      if (!options.inboxQuickReplyPort)
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("PMS Inbox quick replies are unavailable."),
        );
      const { propertyId, quickReplyId } = request.params;
      const context = request.authContext!;
      try {
        const result = await options.inboxQuickReplyPort.archive({
          propertyId,
          quickReplyId,
          ...inboxCommandActor(context),
          ...input.value,
        });
        if (!result.ok) return sendInboxQuickReplyError(reply, result.error);
        if (
          result.value.propertyId !== propertyId ||
          result.value.quickReplyId !== quickReplyId ||
          result.value.version !== input.value.expectedVersion + 1 ||
          !isCanonicalInboxInstant(result.value.archivedAt)
        )
          throw new Error("Inbox quick-reply archive scope mismatch");
        return {
          contractVersion: NATIVE_GUEST_INBOX_CONTRACT_VERSION,
          propertyId: result.value.propertyId,
          quickReplyId: result.value.quickReplyId,
          version: result.value.version,
          archivedAt: result.value.archivedAt,
        };
      } catch {
        request.log.error("PMS Inbox quick-reply archive failed");
        return sendPmsOperationsError(reply, readModelUnavailable("PMS Inbox is unavailable."));
      }
    },
  );

  app.post<{ Params: PmsInboxQuickReplyParams; Body: unknown }>(
    "/properties/:propertyId/messaging/quick-replies/:quickReplyId/preview",
    { onRequest: inboxStaffCommandAuthorization(options) },
    async (request, reply) => {
      const input = parseInboxQuickReplyPreview(request);
      if ("error" in input) return sendPmsOperationsError(reply, input.error);
      if (!options.inboxQuickReplyPort)
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("PMS Inbox quick replies are unavailable."),
        );
      const { propertyId, quickReplyId } = request.params;
      const context = request.authContext!;
      try {
        const result = await options.inboxQuickReplyPort.preview({
          propertyId,
          quickReplyId,
          ...inboxCommandActor(context),
          ...input.value,
        });
        if (!result.ok) return sendInboxQuickReplyError(reply, result.error);
        if (
          !validInboxQuickReplyPreview(result.value, propertyId, quickReplyId, input.value.threadId)
        )
          throw new Error("Inbox quick-reply preview scope mismatch");
        return {
          contractVersion: NATIVE_GUEST_INBOX_CONTRACT_VERSION,
          propertyId: result.value.propertyId,
          quickReplyId: result.value.quickReplyId,
          threadId: result.value.threadId,
          renderedText: result.value.renderedText,
          unresolvedVariables: result.value.unresolvedVariables,
          composerUseAllowed: result.value.composerUseAllowed,
        };
      } catch {
        request.log.error("PMS Inbox quick-reply preview failed");
        return sendPmsOperationsError(reply, readModelUnavailable("PMS Inbox is unavailable."));
      }
    },
  );

  app.post<{ Params: PmsInboxThreadParams; Body: unknown }>(
    "/properties/:propertyId/messaging/threads/:threadId/assist",
    { onRequest: inboxStaffCommandAuthorization(options) },
    async (request, reply) => {
      const input = parseInboxAssistance(request);
      if ("error" in input) return sendPmsOperationsError(reply, input.error);
      if (!options.inboxAssistancePort)
        return sendInboxAssistanceError(reply, {
          code: "assistance_unavailable",
          message: "Inbox assistance is temporarily unavailable.",
        });
      const { propertyId, threadId } = request.params;
      const context = request.authContext!;
      try {
        const result = await options.inboxAssistancePort.assist({
          propertyId,
          threadId,
          ...inboxCommandActor(context),
          ...input.value,
        });
        if (!result.ok) return sendInboxAssistanceError(reply, result.error);
        if (!validInboxAssistance(result.value, propertyId, threadId, input.value))
          throw new Error("Inbox assistance scope mismatch");
        return {
          contractVersion: NATIVE_GUEST_INBOX_CONTRACT_VERSION,
          propertyId: result.value.propertyId,
          threadId: result.value.threadId,
          kind: result.value.kind,
          assistedText: result.value.assistedText,
          attribution: result.value.attribution,
          reviewRequired: result.value.reviewRequired,
          basedThroughMessageId: result.value.basedThroughMessageId,
        };
      } catch {
        request.log.error("PMS Inbox assistance failed");
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("PMS Inbox assistance is unavailable."),
        );
      }
    },
  );

  for (const providerAction of ["no-reply-needed", "close", "preapprove"] as const)
    app.post<{ Params: PmsInboxThreadParams; Body: unknown }>(
      `/properties/:propertyId/messaging/threads/:threadId/provider-actions/${providerAction}`,
      { onRequest: inboxStaffCommandAuthorization(options) },
      async (request, reply) => {
        const input = parseInboxProviderAction(request);
        if ("error" in input) return sendPmsOperationsError(reply, input.error);
        if (options.inboxSendingEnabled === false) return sendInboxSendingPaused(reply);
        if (!options.inboxProviderActionPort)
          return sendPmsOperationsError(
            reply,
            readModelUnavailable("PMS Inbox provider actions are unavailable."),
          );
        const { propertyId, threadId } = request.params;
        try {
          const result = await options.inboxProviderActionPort.noReplyNeeded({
            propertyId,
            threadId,
            expectedVersion: input.value.expectedVersion,
            action:
              providerAction === "preapprove"
                ? "airbnb_preapprove"
                : providerAction === "close"
                  ? "channex_close"
                  : "booking_com_no_reply_needed",
            ...inboxCommandActor(request.authContext!),
            idempotencyKey: input.value.idempotencyKey,
          });
          if (!result.ok) return sendInboxProviderActionError(reply, result.error);
          if (
            !validInboxProviderAction(result.value, propertyId, threadId) ||
            result.value.action !==
              (providerAction === "preapprove"
                ? "airbnb_preapprove"
                : providerAction === "close"
                  ? "channex_close"
                  : "booking_com_no_reply_needed")
          )
            throw new Error("Inbox provider-action scope mismatch");
          return reply.code(202).send({
            contractVersion: NATIVE_GUEST_INBOX_CONTRACT_VERSION,
            propertyId: result.value.propertyId,
            threadId: result.value.threadId,
            action: result.value.action,
            jobId: result.value.jobId,
            acceptedAt: result.value.acceptedAt,
            attentionStateChanged: result.value.attentionStateChanged,
          });
        } catch {
          request.log.error("PMS Inbox provider action failed");
          return sendPmsOperationsError(
            reply,
            readModelUnavailable("PMS Inbox provider actions are unavailable."),
          );
        }
      },
    );

  app.post<{ Params: PmsInboxThreadParams; Body: unknown }>(
    "/properties/:propertyId/messaging/threads/:threadId/read",
    {
      onRequest: async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          sendPmsOperationsError(reply, missingOriginPermission());
          return;
        }
        await enforcePmsPropertyAccessPolicy(
          request,
          reply,
          request.params.propertyId,
          "pms.inbox.read",
          options.propertyAccessRepository,
        );
      },
    },
    async (request, reply) => {
      const input = parseInboxMarkRead(request);
      if ("error" in input) return sendPmsOperationsError(reply, input.error);
      if (!options.inboxMarkReadPort)
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("PMS Inbox read commands are unavailable."),
        );
      const { propertyId, threadId } = request.params;
      const context = request.authContext!;
      try {
        const result = await options.inboxMarkReadPort.markRead({
          propertyId,
          threadId,
          organizationId: context.selectedOrganization.organizationId,
          actorUserId: context.actor.internalUserId,
          actorMembershipId: context.membership.membershipId,
          ...input.value,
          audit: {
            requestId: context.audit.requestId,
            correlationId: context.audit.correlationId ?? context.audit.requestId,
            requestedAt: context.audit.receivedAt,
          },
        });
        if (!result.ok) return sendInboxMarkReadError(reply, result.error);
        if (
          result.value.propertyId !== propertyId ||
          result.value.threadId !== threadId ||
          result.value.readThroughMessageId !== input.value.readThroughMessageId
        )
          throw new Error("Inbox mark-read scope mismatch");
        return { contractVersion: NATIVE_GUEST_INBOX_CONTRACT_VERSION, ...result.value };
      } catch {
        request.log.error("PMS Inbox mark-read failed");
        return sendPmsOperationsError(reply, readModelUnavailable("PMS Inbox is unavailable."));
      }
    },
  );

  // VAY-2496 (decision 257): the team takes an Instagram chat over from Concierge. Nothing is sent,
  // so it works while Inbox sending is off.
  app.post<{ Params: PmsInboxThreadParams; Body: unknown }>(
    "/properties/:propertyId/messaging/threads/:threadId/concierge/take-over",
    { onRequest: inboxStaffCommandAuthorization(options) },
    async (request, reply) => {
      if (!options.inboxConciergePort)
        return sendPmsOperationsError(reply, readModelUnavailable("PMS Inbox is unavailable."));
      const { propertyId, threadId } = request.params;
      const notFound = (): FastifyReply =>
        sendInboxReadError(reply, {
          code: "thread_not_found",
          message: "No Concierge chat with this id at this property.",
        });
      if (!isUuid(threadId)) return notFound();
      try {
        const result = await options.inboxConciergePort.takeOver({ propertyId, threadId });
        if (!result) return notFound();
        request.log.info(
          {
            propertyId,
            threadId,
            actorMembershipId: request.authContext!.membership.membershipId,
          },
          "Concierge chat taken over by the team",
        );
        return {
          contractVersion: NATIVE_GUEST_INBOX_CONTRACT_VERSION,
          propertyId,
          threadId,
          teamActiveUntil: result.teamActiveUntil,
        };
      } catch {
        request.log.error("PMS Inbox Concierge take-over failed");
        return sendPmsOperationsError(reply, readModelUnavailable("PMS Inbox is unavailable."));
      }
    },
  );

  for (const [pathAction, action] of [
    ["done", "done"],
    ["follow-up", "follow_up"],
    ["reopen", "reopen"],
  ] as const satisfies readonly (readonly [string, PmsInboxTriageAction])[]) {
    app.post<{ Params: PmsInboxThreadParams; Body: unknown }>(
      `/properties/:propertyId/messaging/threads/:threadId/${pathAction}`,
      {
        onRequest: async (request, reply) => {
          if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
            sendPmsOperationsError(reply, missingOriginPermission());
            return;
          }
          const context = await enforcePmsPropertyAccessPolicy(
            request,
            reply,
            request.params.propertyId,
            "pms.inbox.reply",
            options.propertyAccessRepository,
          );
          if (context && !hasPermission(context, "pms.inbox.read"))
            sendPmsOperationsError(reply, {
              statusCode: 403,
              code: "missing_permission",
              category: "authorization",
              message: "Missing required PMS Inbox read permission.",
            });
        },
      },
      async (request, reply) => {
        const input = parseInboxTriage(request, action);
        if ("error" in input) return sendPmsOperationsError(reply, input.error);
        if (!options.inboxTriagePort)
          return sendPmsOperationsError(
            reply,
            readModelUnavailable("PMS Inbox triage commands are unavailable."),
          );
        const { propertyId, threadId } = request.params;
        const context = request.authContext!;
        try {
          const result = await options.inboxTriagePort.transition({
            propertyId,
            threadId,
            organizationId: context.selectedOrganization.organizationId,
            actorUserId: context.actor.internalUserId,
            actorMembershipId: context.membership.membershipId,
            action,
            ...input.value,
            audit: {
              requestId: context.audit.requestId,
              correlationId: context.audit.correlationId ?? context.audit.requestId,
              requestedAt: context.audit.receivedAt,
            },
            narrowing: authorityNarrowing(context),
          });
          if (!result.ok) return sendInboxTriageError(reply, result.error);
          if (!validInboxTriageResult(result.value, propertyId, threadId, action, input.value))
            throw new Error("Inbox triage scope mismatch");
          return { contractVersion: NATIVE_GUEST_INBOX_CONTRACT_VERSION, ...result.value };
        } catch {
          request.log.error("PMS Inbox triage command failed");
          return sendPmsOperationsError(reply, readModelUnavailable("PMS Inbox is unavailable."));
        }
      },
    );
  }

  app.post<{ Params: PmsInboxThreadParams; Body: unknown }>(
    "/properties/:propertyId/messaging/threads/:threadId/assignment",
    { onRequest: inboxStaffCommandAuthorization(options) },
    async (request, reply) => {
      const input = parseInboxAssignment(request);
      if ("error" in input) return sendPmsOperationsError(reply, input.error);
      if (!options.inboxStaffCommandPort)
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("PMS Inbox staff commands are unavailable."),
        );
      const { propertyId, threadId } = request.params;
      const context = request.authContext!;
      try {
        const result = await options.inboxStaffCommandPort.assign({
          propertyId,
          threadId,
          organizationId: context.selectedOrganization.organizationId,
          actorUserId: context.actor.internalUserId,
          actorMembershipId: context.membership.membershipId,
          ...input.value,
          audit: inboxCommandAudit(context),
        });
        if (!result.ok) return sendInboxStaffCommandError(reply, result.error);
        if (!validInboxAssignmentResult(result.value, propertyId, threadId, input.value))
          throw new Error("Inbox assignment scope mismatch");
        return {
          contractVersion: NATIVE_GUEST_INBOX_CONTRACT_VERSION,
          propertyId: result.value.propertyId,
          threadId: result.value.threadId,
          assignedTo: result.value.assignedTo
            ? {
                membershipId: result.value.assignedTo.membershipId,
                displayName: result.value.assignedTo.displayName,
              }
            : null,
          threadVersion: result.value.threadVersion,
        };
      } catch {
        request.log.error("PMS Inbox assignment command failed");
        return sendPmsOperationsError(reply, readModelUnavailable("PMS Inbox is unavailable."));
      }
    },
  );

  app.post<{ Params: PmsInboxThreadParams; Body: unknown }>(
    "/properties/:propertyId/messaging/threads/:threadId/notes",
    { onRequest: inboxStaffCommandAuthorization(options) },
    async (request, reply) => {
      const input = parseInboxInternalNote(request);
      if ("error" in input) return sendPmsOperationsError(reply, input.error);
      if (!options.inboxStaffCommandPort)
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("PMS Inbox staff commands are unavailable."),
        );
      const { propertyId, threadId } = request.params;
      const context = request.authContext!;
      try {
        const result = await options.inboxStaffCommandPort.addNote({
          propertyId,
          threadId,
          organizationId: context.selectedOrganization.organizationId,
          actorUserId: context.actor.internalUserId,
          actorMembershipId: context.membership.membershipId,
          ...input.value,
          audit: inboxCommandAudit(context),
        });
        if (!result.ok) return sendInboxStaffCommandError(reply, result.error);
        if (
          !validInboxInternalNoteResult(
            result.value,
            propertyId,
            threadId,
            context.membership.membershipId,
            input.value,
          )
        )
          throw new Error("Inbox internal-note scope mismatch");
        return reply.code(201).send({
          contractVersion: NATIVE_GUEST_INBOX_CONTRACT_VERSION,
          propertyId: result.value.propertyId,
          threadId: result.value.threadId,
          note: {
            id: result.value.note.id,
            author: {
              membershipId: result.value.note.author.membershipId,
              displayName: result.value.note.author.displayName,
            },
            text: result.value.note.text,
            occurredAt: result.value.note.occurredAt,
          },
          threadVersion: result.value.threadVersion,
        });
      } catch {
        request.log.error("PMS Inbox internal-note command failed");
        return sendPmsOperationsError(reply, readModelUnavailable("PMS Inbox is unavailable."));
      }
    },
  );

  app.post<{ Params: PmsInboxThreadParams; Body: unknown }>(
    "/properties/:propertyId/messaging/threads/:threadId/messages",
    {
      onRequest: async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          sendPmsOperationsError(reply, missingOriginPermission());
          return;
        }
        const context = await enforcePmsPropertyAccessPolicy(
          request,
          reply,
          request.params.propertyId,
          "pms.inbox.reply",
          options.propertyAccessRepository,
        );
        // VAY-2527 (decision 250): only a person sends a reply; an AI saves a draft at most. Since
        // VAY-2532 also vayada's executor, running the card a person said Yes to: the command
        // checks that operation inside its transaction.
        if (context?.delegation && !aiChangeOperationId(context))
          sendPmsOperationsError(reply, {
            statusCode: 403,
            code: "delegation_refused",
            category: "authorization",
            message: "Only a person sends a reply to a guest.",
          });
        else if (context && !hasPermission(context, "pms.inbox.read"))
          sendPmsOperationsError(reply, {
            statusCode: 403,
            code: "missing_permission",
            category: "authorization",
            message: "Missing required PMS Inbox read permission.",
          });
      },
    },
    async (request, reply) => {
      const input = parseInboxReply(request);
      if ("error" in input) return sendPmsOperationsError(reply, input.error);
      if (options.inboxSendingEnabled === false) return sendInboxSendingPaused(reply);
      if (!options.inboxReplyPort)
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("PMS Inbox reply commands are unavailable."),
        );
      const { propertyId, threadId } = request.params;
      const context = request.authContext!;
      try {
        const result = await options.inboxReplyPort.reply({
          propertyId,
          threadId,
          organizationId: context.selectedOrganization.organizationId,
          actorUserId: context.actor.internalUserId,
          actorMembershipId: context.membership.membershipId,
          ...input.value,
          audit: {
            requestId: context.audit.requestId,
            correlationId: context.audit.correlationId ?? context.audit.requestId,
            requestedAt: context.audit.receivedAt,
          },
          narrowing: authorityNarrowing(context),
          aiOperationId: aiChangeOperationId(context),
        });
        if (!result.ok) return sendInboxReplyError(reply, result.error);
        if (
          result.value.propertyId !== propertyId ||
          result.value.threadId !== threadId ||
          !isUuid(result.value.messageId) ||
          result.value.threadVersion <= input.value.expectedThreadVersion ||
          !validAcceptedInboxReply(result.value.delivery, result.value.acceptedAt)
        )
          throw new Error("Inbox reply scope mismatch");
        return reply.code(202).send({
          contractVersion: NATIVE_GUEST_INBOX_CONTRACT_VERSION,
          ...result.value,
        });
      } catch {
        request.log.error("PMS Inbox reply failed");
        return sendPmsOperationsError(reply, readModelUnavailable("PMS Inbox is unavailable."));
      }
    },
  );

  // VAY-2527 (decision 250): an AI app saves a reply as a draft. Only an AI change does (people's
  // own drafts stay in their reply box); it never writes over a draft that waits, and nothing
  // reaches the guest until a person presses Send.
  app.post<{ Params: PmsInboxThreadParams; Body: unknown }>(
    "/properties/:propertyId/messaging/threads/:threadId/reply-draft",
    { onRequest: inboxStaffCommandAuthorization(options) },
    async (request, reply) => {
      const context = request.authContext!;
      const aiOperationId = aiChangeOperationId(context);
      if (!aiOperationId)
        return sendPmsOperationsError(reply, {
          statusCode: 403,
          code: "ai_changes_only",
          category: "authorization",
          message: "Only an AI change saves a reply draft here.",
        });
      const input = parseReplyDraftSave(request);
      if ("error" in input) return sendPmsOperationsError(reply, input.error);
      if (!options.inboxReplyDraftPort)
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("PMS Inbox drafts are unavailable."),
        );
      const { propertyId, threadId } = request.params;
      if (!isUuid(threadId)) return sendReplyDraftError(reply, REPLY_DRAFT_THREAD_NOT_FOUND);
      try {
        const result = await options.inboxReplyDraftPort.save({
          propertyId,
          threadId,
          ...input.value,
          madeForUserId: context.actor.internalUserId,
          aiOperationId,
          write: inboxDraftWrite(context, input.idempotencyKey),
        });
        if (!result.ok) return sendReplyDraftError(reply, result.error);
        if (result.value.propertyId !== propertyId || result.value.threadId !== threadId)
          throw new Error("Inbox reply draft scope mismatch");
        return reply.code(201).send({
          contractVersion: NATIVE_GUEST_INBOX_CONTRACT_VERSION,
          ...result.value,
          replayed: result.replayed,
        });
      } catch (error) {
        if (error instanceof IdempotencyKeyConflictError) return sendIdempotencyConflict(reply);
        request.log.error("PMS Inbox reply draft save failed");
        return sendPmsOperationsError(reply, readModelUnavailable("PMS Inbox is unavailable."));
      }
    },
  );

  // A person discards the draft (the reply box's Discard), or Undo of the AI change does, as the
  // person who pressed it. Exactly this draft: one sent or discarded already is not there.
  app.post<{ Params: PmsInboxThreadParams; Body: unknown }>(
    "/properties/:propertyId/messaging/threads/:threadId/reply-draft/discard",
    { onRequest: inboxStaffCommandAuthorization(options) },
    async (request, reply) => {
      const context = request.authContext!;
      if (context.delegation && context.delegation.access !== "change")
        return sendPmsOperationsError(reply, {
          statusCode: 403,
          code: "ai_changes_only",
          category: "authorization",
          message: "An AI discards a reply draft only through Undo.",
        });
      const input = parseReplyDraftDiscard(request);
      if ("error" in input) return sendPmsOperationsError(reply, input.error);
      if (!options.inboxReplyDraftPort)
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("PMS Inbox drafts are unavailable."),
        );
      const { propertyId, threadId } = request.params;
      if (!isUuid(threadId)) return sendReplyDraftError(reply, REPLY_DRAFT_THREAD_NOT_FOUND);
      try {
        const result = await options.inboxReplyDraftPort.discard({
          propertyId,
          threadId,
          draftId: input.value.draftId,
          write: inboxDraftWrite(context, input.idempotencyKey),
        });
        if (!result.ok) return sendReplyDraftError(reply, result.error);
        if (
          result.value.propertyId !== propertyId ||
          result.value.threadId !== threadId ||
          result.value.draftId !== input.value.draftId
        )
          throw new Error("Inbox reply draft scope mismatch");
        return {
          contractVersion: NATIVE_GUEST_INBOX_CONTRACT_VERSION,
          ...result.value,
          replayed: result.replayed,
        };
      } catch (error) {
        if (error instanceof IdempotencyKeyConflictError) return sendIdempotencyConflict(reply);
        request.log.error("PMS Inbox reply draft discard failed");
        return sendPmsOperationsError(reply, readModelUnavailable("PMS Inbox is unavailable."));
      }
    },
  );

  app.get<{ Params: PmsPropertyParams; Querystring: PmsReservationListQuery }>(
    "/properties/:propertyId/reservations",
    async (request, reply) => {
      if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
        return sendPmsOperationsError(reply, {
          statusCode: 403,
          code: "missing_permission",
          category: "authorization",
          message: "PMS operations origin is not allowed.",
        });
      }
      const { propertyId } = request.params;
      const context = await enforcePmsPropertyAccessPolicy(
        request,
        reply,
        propertyId,
        "pms.reservation.read",
        options.propertyAccessRepository,
      );
      if (!context) return reply;
      const canReadGuestContact = hasPermission(context, "pms.guest_contact.read");

      const filters = toReservationFilters(request.query, canReadGuestContact);
      // VAY-2509: an AI searches by a whole reference or name only, never by part of one or by a
      // guest's email or phone, so its searches can't spell out guest data.
      if (context.delegation && "value" in filters) {
        filters.value.searchGuestContact = false;
        filters.value.exactSearch = true;
      }
      if ("error" in filters) return sendPmsOperationsError(reply, filters.error);
      const stayRange = toReservationStayRange(request.query);
      if ("error" in stayRange) return sendPmsOperationsError(reply, stayRange.error);
      if (stayRange.value && hasReservationListFilters(filters.value)) {
        return sendPmsOperationsError(reply, invalidReservationQueryError());
      }

      try {
        const result = stayRange.value
          ? paginateReservationResult(
              await listCalendarReservationsOverlappingStayRange(
                repository,
                propertyId,
                stayRange.value,
                canReadGuestContact,
              ),
              filters.value.limit,
              filters.value.offset,
            )
          : await repository.listReservationsByPropertyId(propertyId, filters.value);
        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          items: result.items.map((item) =>
            redactReservationForActor(
              canReadGuestContact ? item : redactReservationGuestContact(item),
              context,
            ),
          ),
          pagination: {
            total: result.total,
            limit: filters.value.limit,
            offset: filters.value.offset,
          },
          sourceFreshness: result.sourceFreshness ?? {},
        } satisfies PmsReservationListResponse;
      } catch {
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("PMS reservations read model is unavailable."),
        );
      }
    },
  );

  app.get<{ Params: PmsReservationParams }>(
    "/properties/:propertyId/reservations/:guestBookingId",
    async (request, reply) => {
      if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
        return sendPmsOperationsError(reply, {
          statusCode: 403,
          code: "missing_permission",
          category: "authorization",
          message: "PMS operations origin is not allowed.",
        });
      }
      const { propertyId, guestBookingId } = request.params;
      const context = await enforcePmsPropertyAccessPolicy(
        request,
        reply,
        propertyId,
        "pms.reservation.read",
        options.propertyAccessRepository,
      );
      if (!context) return reply;
      const canReadGuestContact = hasPermission(context, "pms.guest_contact.read");

      try {
        const item = await repository.findReservationByGuestBookingId(
          propertyId,
          guestBookingId,
          canReadGuestContact,
        );
        if (!item) {
          return sendPmsOperationsError(reply, {
            statusCode: 404,
            code: "reservation_not_found",
            category: "not_found",
            message: "PMS reservation not found.",
          });
        }

        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          item: redactReservationForActor(
            await withAdditionalGuestProjection(
              item,
              bookingGuestPiiPort,
              propertyId,
              guestBookingId,
              canReadGuestContact,
            ),
            context,
          ),
          sourceFreshness: {},
        } satisfies PmsReservationDetailResponse;
      } catch {
        return sendPmsOperationsError(
          reply,
          readModelUnavailable("PMS reservations read model is unavailable."),
        );
      }
    },
  );

  if (bookingGuestPiiPort) {
    app.patch<{ Params: PmsReservationParams; Body: unknown }>(
      "/properties/:propertyId/reservations/:guestBookingId/primary-guest/nationality",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, {
            statusCode: 403,
            code: "missing_permission",
            category: "authorization",
            message: "PMS operations origin is not allowed.",
          });
        }
        const { propertyId, guestBookingId } = request.params;
        if (
          !(await enforcePmsPropertyAccessPolicy(
            request,
            reply,
            propertyId,
            "pms.reservation.update",
            options.propertyAccessRepository,
          ))
        )
          return reply;

        const command = toPrimaryGuestNationalityCorrectionCommand(
          propertyId,
          guestBookingId,
          request,
        );
        if ("error" in command) return sendPmsOperationsError(reply, command.error);
        const result = await bookingGuestPiiPort.correctPrimaryGuestNationalityForPmsOperations(
          command.value,
        );
        if (!result.ok) return sendBookingGuestPiiCommandError(reply, result);
        const primaryGuest = result.projection.primaryGuest;
        if (!primaryGuest) {
          return sendPmsOperationsError(
            reply,
            readModelUnavailable("Corrected primary guest projection is unavailable."),
          );
        }
        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          guestBookingId,
          primaryGuest: guestForActor(primaryGuest, request.authContext),
          commandMeta: result.commandMeta,
        } satisfies PmsPrimaryGuestNationalityCommandResponse;
      },
    );

    app.get<{ Params: PmsReservationParams }>(
      "/properties/:propertyId/reservations/:guestBookingId/additional-guests",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, {
            statusCode: 403,
            code: "missing_permission",
            category: "authorization",
            message: "PMS operations origin is not allowed.",
          });
        }
        const { propertyId, guestBookingId } = request.params;
        const context = await enforcePmsPropertyAccessPolicy(
          request,
          reply,
          propertyId,
          "pms.reservation.read",
          options.propertyAccessRepository,
        );
        if (!context) return reply;

        const projection = await bookingGuestPiiPort.listGuestPiiForPmsOperations({
          propertyId,
          guestBookingId,
          canReadGuestContact: hasPermission(context, "pms.guest_contact.read"),
        });
        if (!projection) {
          return sendPmsOperationsError(reply, {
            statusCode: 404,
            code: "reservation_not_found",
            category: "not_found",
            message: "PMS reservation not found.",
          });
        }
        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          guestBookingId,
          items: projection.additionalGuests,
        } satisfies PmsAdditionalGuestsResponse;
      },
    );

    app.post<{ Params: PmsReservationParams; Body: unknown }>(
      "/properties/:propertyId/reservations/:guestBookingId/additional-guests",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, {
            statusCode: 403,
            code: "missing_permission",
            category: "authorization",
            message: "PMS operations origin is not allowed.",
          });
        }
        const { propertyId, guestBookingId } = request.params;
        if (
          !(await enforcePmsPropertyAccessPolicy(
            request,
            reply,
            propertyId,
            "pms.reservation.update",
            options.propertyAccessRepository,
          ))
        )
          return reply;

        const command = toAdditionalGuestCreateCommand(propertyId, guestBookingId, request);
        if ("error" in command) return sendPmsOperationsError(reply, command.error);

        const result = await bookingGuestPiiPort.createAdditionalGuestForPmsOperations(
          command.value,
        );
        if (!result.ok) return sendBookingGuestPiiCommandError(reply, result);

        const reservation = await reservationWithAdditionalGuestProjection(
          repository,
          propertyId,
          guestBookingId,
          result.projection,
        );
        if (!reservation) return sendPmsOperationsError(reply, reservationNotFoundError());

        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          guestBookingId,
          additionalGuest: guestForActor(result.additionalGuest, request.authContext),
          reservation: redactReservationForActor(reservation, request.authContext),
          commandMeta: result.commandMeta,
        } satisfies PmsAdditionalGuestCommandResponse;
      },
    );

    app.patch<{ Params: PmsAdditionalGuestParams; Body: unknown }>(
      "/properties/:propertyId/reservations/:guestBookingId/additional-guests/:guestId",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, {
            statusCode: 403,
            code: "missing_permission",
            category: "authorization",
            message: "PMS operations origin is not allowed.",
          });
        }
        const { propertyId, guestBookingId, guestId } = request.params;
        if (
          !(await enforcePmsPropertyAccessPolicy(
            request,
            reply,
            propertyId,
            "pms.reservation.update",
            options.propertyAccessRepository,
          ))
        )
          return reply;

        const command = toAdditionalGuestUpdateCommand(
          propertyId,
          guestBookingId,
          guestId,
          request,
        );
        if ("error" in command) return sendPmsOperationsError(reply, command.error);

        const result = await bookingGuestPiiPort.updateAdditionalGuestForPmsOperations(
          command.value,
        );
        if (!result.ok) return sendBookingGuestPiiCommandError(reply, result);

        const reservation = await reservationWithAdditionalGuestProjection(
          repository,
          propertyId,
          guestBookingId,
          result.projection,
        );
        if (!reservation) return sendPmsOperationsError(reply, reservationNotFoundError());

        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          guestBookingId,
          additionalGuest: guestForActor(result.additionalGuest, request.authContext),
          reservation: redactReservationForActor(reservation, request.authContext),
          commandMeta: result.commandMeta,
        } satisfies PmsAdditionalGuestCommandResponse;
      },
    );

    app.delete<{ Params: PmsAdditionalGuestParams; Body: unknown }>(
      "/properties/:propertyId/reservations/:guestBookingId/additional-guests/:guestId",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, {
            statusCode: 403,
            code: "missing_permission",
            category: "authorization",
            message: "PMS operations origin is not allowed.",
          });
        }
        const { propertyId, guestBookingId, guestId } = request.params;
        if (
          !(await enforcePmsPropertyAccessPolicy(
            request,
            reply,
            propertyId,
            "pms.reservation.update",
            options.propertyAccessRepository,
          ))
        )
          return reply;

        const command = toAdditionalGuestDeleteCommand(
          propertyId,
          guestBookingId,
          guestId,
          request,
        );
        if ("error" in command) return sendPmsOperationsError(reply, command.error);

        const result = await bookingGuestPiiPort.deleteAdditionalGuestForPmsOperations(
          command.value,
        );
        if (!result.ok) return sendBookingGuestPiiCommandError(reply, result);

        const reservation = await reservationWithAdditionalGuestProjection(
          repository,
          propertyId,
          guestBookingId,
          result.projection,
        );
        if (!reservation) return sendPmsOperationsError(reply, reservationNotFoundError());

        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          guestBookingId,
          guestId: result.guestId,
          reservation: redactReservationForActor(reservation, request.authContext),
          commandMeta: result.commandMeta,
        } satisfies PmsAdditionalGuestDeleteResponse;
      },
    );
  }

  /**
   * VAY-2575: recording a payment at the desk (booking mark-paid, desk charge paid or waived) needs
   * `pms.reservation.update`, the key front desk holds for check-in and check-out, on the member's
   * own properties. Owners hold it too. Two steps also need the owner key `pms.operations.manage`,
   * checked in the command: waiving a charge that is already paid, and confirming a booking-page
   * bank transfer or PayPal payment.
   */
  function recordsDeskPayment(request: FastifyRequest, reply: FastifyReply, propertyId: string) {
    return enforcePmsPropertyAccessPolicy(
      request,
      reply,
      propertyId,
      "pms.reservation.update",
      options.propertyAccessRepository,
    );
  }

  async function handleCheckoutChargeMarkPaid(
    request: FastifyRequest<{
      Params: PmsCheckoutChargeParams;
      Body: PmsCheckoutChargeMarkPaidBody;
    }>,
    reply: FastifyReply,
  ): Promise<FastifyReply | PmsCheckoutChargeCommandResponse> {
    if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
      return sendPmsOperationsError(reply, {
        statusCode: 403,
        code: "missing_permission",
        category: "authorization",
        message: "PMS operations origin is not allowed.",
      });
    }
    const { propertyId, guestBookingId, chargeId } = request.params;
    // VAY-2575: the desk key front desk holds for check-in and check-out, on the member's properties.
    if (!(await recordsDeskPayment(request, reply, propertyId))) return reply;

    const commandInput = toCheckoutChargeMarkPaidCommandMetadata(request.body);
    if ("error" in commandInput) return sendPmsOperationsError(reply, commandInput.error);

    // VAY-2573: production never set this, so a default of "on" refused every desk charge paid at
    // check-in and check-out. The charge itself is PMS state; Finance has never read desk charges.
    if (options.checkoutChargeMarkPaidFreezeEnabled === true) {
      return sendPmsOperationsError(reply, {
        statusCode: 409,
        code: "finance_bridge_required",
        category: "conflict",
        message: "Finance settlement bridge is required before marking checkout charges paid.",
      });
    }
    if (!isUuid(chargeId))
      return sendPmsOperationsError(reply, invalidBody("chargeId must be a UUID."));

    if (!commandRepository) {
      return sendPmsOperationsError(reply, {
        statusCode: 500,
        code: "read_model_unavailable",
        category: "read_model",
        message:
          "PMS checkout charge mark-paid must be wired to a durable command service before the freeze can be disabled.",
      });
    }

    const result = await commandRepository.markCheckoutChargePaid({
      propertyId,
      guestBookingId,
      chargeId,
      ...commandInput.value,
      audit: pmsOperationsCommandAudit(
        request,
        commandInput.value.commandId,
        "Mark checkout charge paid",
      ),
    });
    if (!result.ok) return sendPmsCheckoutChargeCommandError(reply, result);

    return {
      contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
      propertyId,
      guestBookingId,
      charge: result.charge,
      commandMeta: result.commandMeta,
    } satisfies PmsCheckoutChargeCommandResponse;
  }

  app.post<{ Params: PmsCheckoutChargeParams; Body: PmsCheckoutChargeMarkPaidBody }>(
    "/properties/:propertyId/reservations/:guestBookingId/checkout-charges/:chargeId/paid",
    handleCheckoutChargeMarkPaid,
  );

  app.post<{ Params: PmsCheckoutChargeParams; Body: PmsCheckoutChargeMarkPaidBody }>(
    "/properties/:propertyId/reservations/:guestBookingId/checkout-charges/:chargeId/mark-paid",
    handleCheckoutChargeMarkPaid,
  );

  if (options.roomClosureRepository) {
    const closure = options.roomClosureRepository;
    for (const method of ["GET", "POST"] as const)
      app.route<{ Params: PmsRoomTypeParams; Body: unknown }>({
        method,
        url: `/properties/:propertyId/room-types/:roomTypeId/${method === "GET" ? "closure-impact" : "close"}`,
        handler: async (request, reply) => {
          if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? []))
            return sendPmsOperationsError(reply, originNotAllowed());
          const { propertyId, roomTypeId } = request.params;
          if (!enforcePmsOperationsManagePolicy(request, reply, propertyId, ["owner", "operator"]))
            return reply;
          if (!isUuid(propertyId) || !isUuid(roomTypeId))
            return sendPmsOperationsError(
              reply,
              invalidBody("Property and room IDs must be UUIDs."),
            );
          const context = request.authContext!;
          if (context.selectedOrganization.kind !== "hotel_group")
            return reply.code(403).send({ ok: false, error: { code: "setup_scope_unavailable" } });
          const scope = {
            propertyId,
            roomTypeId,
            organizationId: context.selectedOrganization.organizationId,
            actorUserId: context.actor.internalUserId,
          };
          let result;
          if (method === "GET") result = await closure.preview(scope);
          else {
            const raw = objectBody(request.body);
            const idempotencyKey = singleIdempotencyKey(request);
            const revisions = [
              "expectedRoomFactsRevision",
              "expectedRoomUnitsRevision",
              "expectedCalendarRevision",
            ] as const;
            if (
              !raw ||
              !idempotencyKey ||
              Object.keys(raw).length !== 4 ||
              !revisions.every(
                (key) =>
                  Number.isSafeInteger(raw[key]) &&
                  Number(raw[key]) > 0 &&
                  Number(raw[key]) <= 2147483647,
              ) ||
              !(
                raw.expectedActivePublicationRevisionId === null ||
                (typeof raw.expectedActivePublicationRevisionId === "string" &&
                  isUuid(raw.expectedActivePublicationRevisionId))
              )
            )
              return sendPmsOperationsError(
                reply,
                invalidBody(
                  "Closure requires three source revisions, the active publication revision (or null), and one Idempotency-Key header.",
                ),
              );
            result = await closure.closeRoom({
              ...scope,
              idempotencyKey,
              expectedRoomFactsRevision: Number(raw.expectedRoomFactsRevision),
              expectedRoomUnitsRevision: Number(raw.expectedRoomUnitsRevision),
              expectedCalendarRevision: Number(raw.expectedCalendarRevision),
              expectedActivePublicationRevisionId: raw.expectedActivePublicationRevisionId as
                | string
                | null,
              requestId: context.audit.requestId,
              correlationId: context.audit.correlationId,
            });
          }
          return reply
            .code(
              result.ok
                ? 200
                : result.error.code === "setup_scope_unavailable"
                  ? 403
                  : result.error.code === "room_type_not_found"
                    ? 404
                    : 409,
            )
            .send(result);
        },
      });
  }

  if (commandRepository) {
    app.patch<{ Params: PmsRoomTypeParams; Body: unknown }>(
      "/properties/:propertyId/room-types/:roomTypeId",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, {
            statusCode: 403,
            code: "missing_permission",
            category: "authorization",
            message: "PMS operations origin is not allowed.",
          });
        }
        const { propertyId, roomTypeId } = request.params;
        // VAY-2617: a room type's location is Rooms & Rates work; its cancellation terms (money)
        // stay with the owner key.
        if (
          !enforcePmsOperationsManagePolicy(
            request,
            reply,
            propertyId,
            undefined,
            changesRoomTypeTerms(request.body)
              ? "pms.operations.manage"
              : firstHeldPermission(request, ["pms.rooms_rates.manage", "pms.operations.manage"]),
          )
        )
          return reply;

        const command = toRoomTypeUpdateCommand(propertyId, roomTypeId, request);
        if ("error" in command) return sendPmsOperationsError(reply, command.error);

        const result = await commandRepository.updateRoomTypeLocation(command.value);
        if (!result.ok) return sendPmsRoomTypeCommandError(reply, result);

        if (command.value.flexibleCancellationPolicy && options.inventoryPublicOfferProjector) {
          try {
            await options.inventoryPublicOfferProjector.projectPending({ propertyId });
          } catch (error) {
            request.log.error(
              { error, propertyId, roomTypeId },
              "PMS inventory public-offer projection remains pending",
            );
          }
        }

        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          item: result.roomType,
          commandMeta: result.commandMeta,
        } satisfies PmsRoomTypeCommandResponse;
      },
    );

    app.post<{ Params: PmsRoomTypeParams; Body: unknown }>(
      "/properties/:propertyId/room-types/:roomTypeId/duplicate",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, originNotAllowed());
        }
        const { propertyId, roomTypeId } = request.params;
        // Duplicating, checking and deleting a room type are Rooms & Rates work (VAY-2617).
        if (
          !enforcePmsOperationsManagePolicy(
            request,
            reply,
            propertyId,
            undefined,
            firstHeldPermission(request, ["pms.rooms_rates.manage", "pms.operations.manage"]),
          )
        )
          return reply;
        const command = toRoomTypeLifecycleCommand(
          propertyId,
          roomTypeId,
          request,
          "Duplicate room type",
        );
        if ("error" in command) return sendPmsOperationsError(reply, command.error);
        const result = await commandRepository.duplicateRoomType(command.value);
        if (!result.ok) return sendPmsRoomTypeCommandError(reply, result);
        return reply.code(201).send({
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          item: result.roomType,
          commandMeta: result.commandMeta,
        } satisfies PmsRoomTypeCommandResponse);
      },
    );

    app.get<{ Params: PmsRoomTypeParams }>(
      "/properties/:propertyId/room-types/:roomTypeId/retirement-impact",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, originNotAllowed());
        }
        const { propertyId, roomTypeId } = request.params;
        // Duplicating, checking and deleting a room type are Rooms & Rates work (VAY-2617).
        if (
          !enforcePmsOperationsManagePolicy(
            request,
            reply,
            propertyId,
            undefined,
            firstHeldPermission(request, ["pms.rooms_rates.manage", "pms.operations.manage"]),
          )
        )
          return reply;
        if (!isUuid(roomTypeId))
          return sendPmsOperationsError(reply, invalidBody("roomTypeId must be a UUID."));
        const impact = await commandRepository.inspectRoomTypeRetirement(propertyId, roomTypeId);
        return impact
          ? reply.code(200).send(impact)
          : sendPmsOperationsError(reply, {
              statusCode: 404,
              code: "room_type_not_found",
              category: "not_found",
              message: `PMS room type ${roomTypeId} was not found.`,
            });
      },
    );

    app.delete<{ Params: PmsRoomTypeParams; Body: unknown }>(
      "/properties/:propertyId/room-types/:roomTypeId",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, originNotAllowed());
        }
        const { propertyId, roomTypeId } = request.params;
        // Duplicating, checking and deleting a room type are Rooms & Rates work (VAY-2617).
        if (
          !enforcePmsOperationsManagePolicy(
            request,
            reply,
            propertyId,
            undefined,
            firstHeldPermission(request, ["pms.rooms_rates.manage", "pms.operations.manage"]),
          )
        )
          return reply;
        const command = toRoomTypeLifecycleCommand(
          propertyId,
          roomTypeId,
          request,
          "Retire room type",
        );
        if ("error" in command) return sendPmsOperationsError(reply, command.error);
        const result = await commandRepository.retireRoomType(command.value);
        if (!result.ok) return sendPmsRoomTypeRetireCommandError(reply, result);
        return reply.code(200).send({
          ...result.impact,
          commandMeta: result.commandMeta,
        });
      },
    );

    app.get<{ Params: PmsReservationParams }>(
      "/properties/:propertyId/reservations/:guestBookingId/checkout-charges",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, {
            statusCode: 403,
            code: "missing_permission",
            category: "authorization",
            message: "PMS operations origin is not allowed.",
          });
        }
        const { propertyId, guestBookingId } = request.params;
        if (
          !(await enforcePmsPropertyAccessPolicy(
            request,
            reply,
            propertyId,
            "pms.reservation.read",
            options.propertyAccessRepository,
          ))
        )
          return reply;

        try {
          const charges = await commandRepository.listCheckoutCharges(propertyId, guestBookingId);
          if (!charges) return sendPmsOperationsError(reply, reservationNotFoundError());

          return {
            contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
            propertyId,
            guestBookingId,
            items: charges,
          } satisfies PmsCheckoutChargesResponse;
        } catch {
          return sendPmsOperationsError(
            reply,
            readModelUnavailable("PMS checkout charges read model is unavailable."),
          );
        }
      },
    );

    app.post<{ Params: PmsReservationParams; Body: unknown }>(
      "/properties/:propertyId/reservations/:guestBookingId/checkout-charges",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, {
            statusCode: 403,
            code: "missing_permission",
            category: "authorization",
            message: "PMS operations origin is not allowed.",
          });
        }
        const { propertyId, guestBookingId } = request.params;
        if (
          !(await enforcePmsPropertyAccessPolicy(
            request,
            reply,
            propertyId,
            "pms.reservation.update",
            options.propertyAccessRepository,
          ))
        )
          return reply;

        const command = toCheckoutChargeCreateCommand(propertyId, guestBookingId, request);
        if ("error" in command) return sendPmsOperationsError(reply, command.error);

        const result = await commandRepository.createCheckoutCharge(command.value);
        if (!result.ok) return sendPmsCheckoutChargeCommandError(reply, result);

        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          guestBookingId,
          charge: result.charge,
          commandMeta: result.commandMeta,
        } satisfies PmsCheckoutChargeCommandResponse;
      },
    );

    app.post<{ Params: PmsCheckoutChargeParams; Body: unknown }>(
      "/properties/:propertyId/reservations/:guestBookingId/checkout-charges/:chargeId/waive",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, {
            statusCode: 403,
            code: "missing_permission",
            category: "authorization",
            message: "PMS operations origin is not allowed.",
          });
        }
        const { propertyId, guestBookingId, chargeId } = request.params;
        const context = await recordsDeskPayment(request, reply, propertyId);
        if (!context) return reply;

        const command = toCheckoutChargeWaiveCommand(propertyId, guestBookingId, chargeId, request);
        if ("error" in command) return sendPmsOperationsError(reply, command.error);

        const result = await commandRepository.waiveCheckoutCharge({
          ...command.value,
          allowWaivePaid: hasPermission(context, "pms.operations.manage"),
        });
        if (!result.ok) return sendPmsCheckoutChargeCommandError(reply, result);

        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          guestBookingId,
          charge: result.charge,
          commandMeta: result.commandMeta,
        } satisfies PmsCheckoutChargeCommandResponse;
      },
    );

    app.post<{ Params: PmsReservationParams; Body: PmsCheckOutCommandBody }>(
      "/properties/:propertyId/reservations/:guestBookingId/check-out",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, {
            statusCode: 403,
            code: "missing_permission",
            category: "authorization",
            message: "PMS operations origin is not allowed.",
          });
        }
        const { propertyId, guestBookingId } = request.params;
        if (
          !(await enforcePmsPropertyAccessPolicy(
            request,
            reply,
            propertyId,
            "pms.reservation.update",
            options.propertyAccessRepository,
          ))
        )
          return reply;
        if (
          !(await enforceAiChangeCardReads(
            request,
            reply,
            propertyId,
            options.propertyAccessRepository,
          ))
        )
          return reply;

        const command = toCheckOutCommand(propertyId, guestBookingId, request);
        if ("error" in command) return sendPmsOperationsError(reply, command.error);

        const result = await commandRepository.executeCheckOutCommand(command.value);
        if (!result.ok) return sendPmsCheckOutCommandError(reply, result);

        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          guestBookingId,
          reservation: redactReservationForActor(result.reservation, request.authContext),
          checkout: result.checkout,
          charges: result.charges,
          commandMeta: result.commandMeta,
        } satisfies PmsCheckOutCommandResponse;
      },
    );
  }

  if (commandRepository) {
    for (const templateRoute of [
      {
        path: "/properties/:propertyId/check-in-checklist",
        templateKind: "check_in_checklist",
        unavailableMessage: "PMS check-in checklist template read model is unavailable.",
      },
      {
        path: "/properties/:propertyId/check-out-inspection",
        templateKind: "check_out_inspection",
        unavailableMessage: "PMS check-out inspection template read model is unavailable.",
      },
    ] as const) {
      app.get<{ Params: PmsPropertyParams }>(templateRoute.path, async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, {
            statusCode: 403,
            code: "missing_permission",
            category: "authorization",
            message: "PMS operations origin is not allowed.",
          });
        }
        const { propertyId } = request.params;
        if (
          !(await enforcePmsPropertyAccessPolicy(
            request,
            reply,
            propertyId,
            "pms.reservation.read",
            options.propertyAccessRepository,
          ))
        )
          return reply;

        try {
          const template = await commandRepository.getOperationalTemplate(
            propertyId,
            templateRoute.templateKind,
          );
          return {
            contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
            propertyId,
            template,
          } satisfies PmsOperationalTemplateResponse;
        } catch {
          return sendPmsOperationsError(
            reply,
            readModelUnavailable(templateRoute.unavailableMessage),
          );
        }
      });

      app.put<{ Params: PmsPropertyParams; Body: unknown }>(
        templateRoute.path,
        async (request, reply) => {
          if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
            return sendPmsOperationsError(reply, {
              statusCode: 403,
              code: "missing_permission",
              category: "authorization",
              message: "PMS operations origin is not allowed.",
            });
          }
          const { propertyId } = request.params;
          if (!enforcePmsOperationsManagePolicy(request, reply, propertyId)) return reply;

          const command = toOperationalTemplateUpdateCommand(
            propertyId,
            templateRoute.templateKind,
            request,
          );
          if ("error" in command) return sendPmsOperationsError(reply, command.error);

          const result = await commandRepository.updateOperationalTemplate(command.value);
          if (!result.ok) {
            return sendPmsOperationsError(reply, {
              statusCode: result.statusCode,
              code: result.code,
              category: "conflict",
              message: result.message,
            });
          }

          return {
            contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
            propertyId,
            template: result.template,
            commandMeta: result.commandMeta,
          } satisfies PmsOperationalTemplateCommandResponse;
        },
      );
    }

    app.get<{ Params: PmsReservationParams }>(
      "/properties/:propertyId/reservations/:guestBookingId/notes",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, {
            statusCode: 403,
            code: "missing_permission",
            category: "authorization",
            message: "PMS operations origin is not allowed.",
          });
        }
        const { propertyId, guestBookingId } = request.params;
        if (
          !(await enforcePmsPropertyAccessPolicy(
            request,
            reply,
            propertyId,
            "pms.reservation.read",
            options.propertyAccessRepository,
          ))
        )
          return reply;

        try {
          const notes = await commandRepository.listPrivateNotes(propertyId, guestBookingId);
          if (!notes) {
            return sendPmsOperationsError(reply, {
              statusCode: 404,
              code: "reservation_not_found",
              category: "not_found",
              message: "PMS reservation not found.",
            });
          }

          return {
            contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
            propertyId,
            guestBookingId,
            items: notes,
          } satisfies PmsPrivateNotesResponse;
        } catch {
          return sendPmsOperationsError(
            reply,
            readModelUnavailable("PMS private notes read model is unavailable."),
          );
        }
      },
    );

    app.post<{ Params: PmsReservationParams; Body: unknown }>(
      "/properties/:propertyId/reservations/:guestBookingId/notes",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, {
            statusCode: 403,
            code: "missing_permission",
            category: "authorization",
            message: "PMS operations origin is not allowed.",
          });
        }
        const { propertyId, guestBookingId } = request.params;
        if (
          !(await enforcePmsPropertyAccessPolicy(
            request,
            reply,
            propertyId,
            "pms.reservation.update",
            options.propertyAccessRepository,
          ))
        )
          return reply;

        const command = toPrivateNoteCreateCommand(propertyId, guestBookingId, request);
        if ("error" in command) return sendPmsOperationsError(reply, command.error);

        const result = await commandRepository.createPrivateNote(command.value);
        if (!result.ok) {
          return sendPmsOperationsError(reply, {
            statusCode: result.statusCode,
            code: result.code,
            category: result.statusCode === 404 ? "not_found" : "conflict",
            message: result.message,
          });
        }

        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          guestBookingId,
          note: result.note,
          commandMeta: result.commandMeta,
        } satisfies PmsPrivateNoteCommandResponse;
      },
    );

    app.delete<{ Params: PmsPrivateNoteParams; Body: unknown }>(
      "/properties/:propertyId/reservations/:guestBookingId/notes/:noteId",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, {
            statusCode: 403,
            code: "missing_permission",
            category: "authorization",
            message: "PMS operations origin is not allowed.",
          });
        }
        const { propertyId, guestBookingId, noteId } = request.params;
        if (
          !(await enforcePmsPropertyAccessPolicy(
            request,
            reply,
            propertyId,
            "pms.reservation.update",
            options.propertyAccessRepository,
          ))
        )
          return reply;

        const command = toPrivateNoteDeleteCommand(propertyId, guestBookingId, noteId, request);
        if ("error" in command) return sendPmsOperationsError(reply, command.error);

        const result = await commandRepository.deletePrivateNote(command.value);
        if (!result.ok) {
          return sendPmsOperationsError(reply, {
            statusCode: result.statusCode,
            code: result.code,
            category: result.statusCode === 404 ? "not_found" : "conflict",
            message: result.message,
          });
        }

        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          guestBookingId,
          noteId: result.noteId,
          commandMeta: result.commandMeta,
        } satisfies PmsPrivateNoteDeleteResponse;
      },
    );

    app.patch<{ Params: PmsPrivateNoteParams; Body: unknown }>(
      "/properties/:propertyId/reservations/:guestBookingId/notes/:noteId",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, {
            statusCode: 403,
            code: "missing_permission",
            category: "authorization",
            message: "PMS operations origin is not allowed.",
          });
        }
        const { propertyId, guestBookingId, noteId } = request.params;
        if (
          !(await enforcePmsPropertyAccessPolicy(
            request,
            reply,
            propertyId,
            "pms.reservation.update",
            options.propertyAccessRepository,
          ))
        )
          return reply;

        const command = toPrivateNoteUpdateCommand(propertyId, guestBookingId, noteId, request);
        if ("error" in command) return sendPmsOperationsError(reply, command.error);

        const result = await commandRepository.updatePrivateNote(command.value);
        if (!result.ok) {
          return sendPmsOperationsError(reply, {
            statusCode: result.statusCode,
            code: result.code,
            category: result.statusCode === 404 ? "not_found" : "conflict",
            message: result.message,
          });
        }

        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          guestBookingId,
          note: result.note,
          commandMeta: result.commandMeta,
        } satisfies PmsPrivateNoteCommandResponse;
      },
    );

    app.patch<{ Params: PmsReservationParams; Body: unknown }>(
      "/properties/:propertyId/reservations/:guestBookingId/assignments",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, {
            statusCode: 403,
            code: "missing_permission",
            category: "authorization",
            message: "PMS operations origin is not allowed.",
          });
        }
        const { propertyId, guestBookingId } = request.params;
        if (
          !(await enforcePmsPropertyAccessPolicy(
            request,
            reply,
            propertyId,
            "pms.reservation.update",
            options.propertyAccessRepository,
          ))
        )
          return reply;
        if (
          !(await enforceAiChangeCardReads(
            request,
            reply,
            propertyId,
            options.propertyAccessRepository,
          ))
        )
          return reply;

        const command = toAssignmentCommand(propertyId, guestBookingId, request.body);
        if ("error" in command) return sendPmsOperationsError(reply, command.error);

        const result = await commandRepository.executeAssignmentCommand(command.value);
        if (!result.ok) {
          return sendPmsOperationsError(reply, {
            statusCode: result.statusCode,
            code: result.code,
            category: result.statusCode === 404 ? "not_found" : "conflict",
            message: result.message,
          });
        }

        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          reservation: redactReservationForActor(result.reservation, request.authContext),
          commandMeta: result.commandMeta,
        } satisfies PmsOperationsCommandResponse;
      },
    );

    app.patch<{ Params: PmsReservationParams; Body: unknown }>(
      "/properties/:propertyId/reservations/:guestBookingId/status",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, {
            statusCode: 403,
            code: "missing_permission",
            category: "authorization",
            message: "PMS operations origin is not allowed.",
          });
        }
        const { propertyId, guestBookingId } = request.params;
        if (
          !(await enforcePmsPropertyAccessPolicy(
            request,
            reply,
            propertyId,
            "pms.reservation.update",
            options.propertyAccessRepository,
          ))
        )
          return reply;

        const command = toOperationalStatusCommand(propertyId, guestBookingId, request);
        if ("error" in command) return sendPmsOperationsError(reply, command.error);

        const result = await commandRepository.executeOperationalStatusCommand(command.value);
        if (!result.ok) return sendPmsOperationalCommandError(reply, result);

        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          reservation: redactReservationForActor(result.reservation, request.authContext),
          commandMeta: result.commandMeta,
        } satisfies PmsOperationsCommandResponse;
      },
    );

    app.post<{ Params: PmsReservationParams; Body: unknown }>(
      "/properties/:propertyId/reservations/:guestBookingId/accept",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, {
            statusCode: 403,
            code: "missing_permission",
            category: "authorization",
            message: "PMS operations origin is not allowed.",
          });
        }
        const { propertyId, guestBookingId } = request.params;
        if (
          !(await enforcePmsPropertyAccessPolicy(
            request,
            reply,
            propertyId,
            "pms.reservation.update",
            options.propertyAccessRepository,
          ))
        )
          return reply;
        // VAY-2532 D1: an AI change's card shows the booking and what accepting it charges.
        if (
          !(await enforceAiChangeCardReads(
            request,
            reply,
            propertyId,
            options.propertyAccessRepository,
            "pms.reservation.read",
          ))
        )
          return reply;
        const command = toBookingLifecycleCommand(
          propertyId,
          guestBookingId,
          request,
          "Accept booking",
        );
        if ("error" in command) return sendPmsOperationsError(reply, command.error);
        const expectedAmount = toExpectedAcceptAmount(
          request.body as Record<string, unknown>,
          request.authContext?.delegation?.access === "change",
        );
        if ("error" in expectedAmount) return sendPmsOperationsError(reply, expectedAmount.error);
        const result = await commandRepository.acceptBooking({
          ...command.value,
          ...expectedAmount.value,
        });
        if (!result.ok) return sendPmsOperationalCommandError(reply, result);
        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          reservation: redactReservationForActor(result.reservation, request.authContext),
          commandMeta: result.commandMeta,
        } satisfies PmsOperationsCommandResponse;
      },
    );

    app.post<{ Params: PmsReservationParams; Body: unknown }>(
      "/properties/:propertyId/reservations/:guestBookingId/mark-paid",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, {
            statusCode: 403,
            code: "missing_permission",
            category: "authorization",
            message: "PMS operations origin is not allowed.",
          });
        }
        const { propertyId, guestBookingId } = request.params;
        const context = await recordsDeskPayment(request, reply, propertyId);
        if (!context) return reply;
        // VAY-2532 B2: an AI change's card shows the booking and its amount.
        if (
          !(await enforceAiChangeCardReads(
            request,
            reply,
            propertyId,
            options.propertyAccessRepository,
            "pms.reservation.read",
          ))
        )
          return reply;
        const command = toBookingLifecycleCommand(
          propertyId,
          guestBookingId,
          request,
          "Mark booking paid",
        );
        if ("error" in command) return sendPmsOperationsError(reply, command.error);
        const expectedBalance = toExpectedBalance(
          request.body as Record<string, unknown>,
          context.delegation?.access === "change",
        );
        if ("error" in expectedBalance) return sendPmsOperationsError(reply, expectedBalance.error);
        const settlementMethod = (request.body as Record<string, unknown>).settlementMethod;
        if (
          settlementMethod !== undefined &&
          !(PMS_DESK_SETTLEMENT_METHODS as readonly unknown[]).includes(settlementMethod)
        ) {
          return sendPmsOperationsError(
            reply,
            invalidBody(
              `settlementMethod must be one of ${PMS_DESK_SETTLEMENT_METHODS.join(", ")}.`,
            ),
          );
        }
        const result = await commandRepository.markBookingPaid({
          ...command.value,
          ...expectedBalance.value,
          ...(settlementMethod
            ? { settlementMethod: settlementMethod as PmsDeskSettlementMethod }
            : {}),
          // VAY-2575: confirming a booking-page bank transfer or PayPal payment stays with the owner.
          allowRemoteConfirmation: hasPermission(context, "pms.operations.manage"),
          ...(aiChangeOperationId(context) ? { aiOperationId: aiChangeOperationId(context)! } : {}),
        });
        if (!result.ok) return sendPmsOperationalCommandError(reply, result);
        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          reservation: redactReservationForActor(result.reservation, request.authContext),
          commandMeta: result.commandMeta,
        } satisfies PmsOperationsCommandResponse;
      },
    );

    app.post<{ Params: PmsReservationParams; Body: unknown }>(
      "/properties/:propertyId/reservations/:guestBookingId/check-in",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, {
            statusCode: 403,
            code: "missing_permission",
            category: "authorization",
            message: "PMS operations origin is not allowed.",
          });
        }
        const { propertyId, guestBookingId } = request.params;
        if (
          !(await enforcePmsPropertyAccessPolicy(
            request,
            reply,
            propertyId,
            "pms.reservation.update",
            options.propertyAccessRepository,
          ))
        )
          return reply;
        if (
          !(await enforceAiChangeCardReads(
            request,
            reply,
            propertyId,
            options.propertyAccessRepository,
          ))
        )
          return reply;

        const command = toCheckInCommand(propertyId, guestBookingId, request);
        if ("error" in command) return sendPmsOperationsError(reply, command.error);

        const result = await commandRepository.executeCheckInCommand(command.value);
        if (!result.ok) return sendPmsOperationalCommandError(reply, result);

        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          reservation: redactReservationForActor(result.reservation, request.authContext),
          commandMeta: result.commandMeta,
        } satisfies PmsOperationsCommandResponse;
      },
    );

    if (commandRepository.reverseCheckIn) {
      // VAY-2559: a check-in taken back (Undo), with the check-in's own permission.
      app.post<{ Params: PmsReservationParams; Body: unknown }>(
        "/properties/:propertyId/reservations/:guestBookingId/reverse-check-in",
        async (request, reply) => {
          if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
            return sendPmsOperationsError(reply, originNotAllowed());
          }
          const { propertyId, guestBookingId } = request.params;
          if (
            !(await enforcePmsPropertyAccessPolicy(
              request,
              reply,
              propertyId,
              "pms.reservation.update",
              options.propertyAccessRepository,
            ))
          )
            return reply;

          const command = toCheckInReverseCommand(propertyId, guestBookingId, request);
          if ("error" in command) return sendPmsOperationsError(reply, command.error);

          const result = await commandRepository.reverseCheckIn!(command.value);
          if (!result.ok) return sendPmsOperationalCommandError(reply, result);

          return {
            contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
            propertyId,
            reservation: redactReservationForActor(result.reservation, request.authContext),
            commandMeta: result.commandMeta,
          } satisfies PmsOperationsCommandResponse;
        },
      );
    }

    app.post<{ Params: PmsReservationParams; Body: unknown }>(
      "/properties/:propertyId/reservations/:guestBookingId/no-show",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, {
            statusCode: 403,
            code: "missing_permission",
            category: "authorization",
            message: "PMS operations origin is not allowed.",
          });
        }
        const { propertyId, guestBookingId } = request.params;
        if (
          !(await enforcePmsPropertyAccessPolicy(
            request,
            reply,
            propertyId,
            "pms.reservation.cancel",
            options.propertyAccessRepository,
          ))
        )
          return reply;

        const command = toNoShowCommand(propertyId, guestBookingId, request);
        if ("error" in command) return sendPmsOperationsError(reply, command.error);

        const result = await commandRepository.executeNoShowCommand(command.value);
        if (!result.ok) return sendPmsOperationalCommandError(reply, result);

        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          reservation: redactReservationForActor(result.reservation, request.authContext),
          commandMeta: result.commandMeta,
        } satisfies PmsOperationsCommandResponse;
      },
    );

    app.post<{ Params: PmsReservationParams; Querystring: unknown; Body: unknown }>(
      "/properties/:propertyId/reservations/:guestBookingId/cancel",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
          return sendPmsOperationsError(reply, {
            statusCode: 403,
            code: "missing_permission",
            category: "authorization",
            message: "PMS operations origin is not allowed.",
          });
        }
        const { propertyId, guestBookingId } = request.params;
        if (
          !(await enforcePmsPropertyAccessPolicy(
            request,
            reply,
            propertyId,
            "pms.reservation.cancel",
            options.propertyAccessRepository,
          ))
        )
          return reply;
        if (
          requestsRetainedCharge(request.body) &&
          !enforcePmsFinanceManagePolicy(request, reply, propertyId)
        )
          return reply;
        const command = toManualCancellationCommand(propertyId, guestBookingId, request);
        if ("error" in command) return sendPmsOperationsError(reply, command.error);
        if (!commandRepository.cancelManualBooking)
          return sendPmsOperationsError(
            reply,
            readModelUnavailable("Cancellation is unavailable."),
          );
        const result = await commandRepository.cancelManualBooking(command.value);
        if (!result.ok) return sendPmsOperationalCommandError(reply, result);
        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          reservation: redactReservationForActor(result.reservation, request.authContext),
          commandMeta: result.commandMeta,
        } satisfies PmsOperationsCommandResponse;
      },
    );

    app.post<{ Params: PmsReservationParams; Querystring: unknown; Body: unknown }>(
      "/properties/:propertyId/reservations/:guestBookingId/refund",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? []))
          return sendPmsOperationsError(reply, {
            statusCode: 403,
            code: "missing_permission",
            category: "authorization",
            message: "PMS operations origin is not allowed.",
          });
        const { propertyId, guestBookingId } = request.params;
        // VAY-2643: a person records a refund; no AI, whatever rights it was given.
        const caller = request.authContext;
        if (caller && (caller.delegation || caller.audit.source === "agent"))
          return sendPmsOperationsError(reply, {
            statusCode: 403,
            code: "delegation_refused",
            category: "authorization",
            message: "Only a person records a refund.",
          });
        if (!enforcePmsOperationsManagePolicy(request, reply, propertyId)) return reply;
        if (!enforcePmsFinanceManagePolicy(request, reply, propertyId)) return reply;
        const command = toManualRefundCommand(propertyId, guestBookingId, request);
        if ("error" in command) return sendPmsOperationsError(reply, command.error);
        if (!commandRepository.refundManualBooking)
          return sendPmsOperationsError(reply, readModelUnavailable("Refund is unavailable."));
        const result = await commandRepository.refundManualBooking(command.value);
        if (!result.ok) return sendPmsOperationalCommandError(reply, result);
        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          reservation: redactReservationForActor(result.reservation, request.authContext),
          commandMeta: result.commandMeta,
        } satisfies PmsOperationsCommandResponse;
      },
    );

    app.post<{ Params: PmsReservationParams; Querystring: unknown; Body: unknown }>(
      "/properties/:propertyId/reservations/:guestBookingId/correct-stays",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? []))
          return sendPmsOperationsError(reply, {
            statusCode: 403,
            code: "missing_permission",
            category: "authorization",
            message: "PMS operations origin is not allowed.",
          });
        const { propertyId, guestBookingId } = request.params;
        if (
          !(await enforcePmsPropertyAccessPolicy(
            request,
            reply,
            propertyId,
            "pms.reservation.update",
            options.propertyAccessRepository,
          ))
        )
          return reply;
        const command = toManualStayCorrectionCommand(propertyId, guestBookingId, request);
        if ("error" in command) return sendPmsOperationsError(reply, command.error);
        if (!commandRepository.correctManualBookingStays)
          return sendPmsOperationsError(
            reply,
            readModelUnavailable("Manual stay correction is unavailable."),
          );
        const result = await commandRepository.correctManualBookingStays(command.value);
        if (!result.ok) return sendPmsOperationalCommandError(reply, result);
        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          reservation: redactReservationForActor(result.reservation, request.authContext),
          commandMeta: result.commandMeta,
        } satisfies PmsOperationsCommandResponse;
      },
    );

    app.post<{ Params: PmsReservationParams; Querystring: unknown; Body: unknown }>(
      "/properties/:propertyId/reservations/:guestBookingId/correct-prices",
      async (request, reply) => {
        if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? []))
          return sendPmsOperationsError(reply, {
            statusCode: 403,
            code: "missing_permission",
            category: "authorization",
            message: "PMS operations origin is not allowed.",
          });
        const { propertyId, guestBookingId } = request.params;
        if (!enforcePmsOperationsManagePolicy(request, reply, propertyId)) return reply;
        if (!enforcePmsFinanceManagePolicy(request, reply, propertyId)) return reply;
        const command = toManualPriceCorrectionCommand(propertyId, guestBookingId, request);
        if ("error" in command) return sendPmsOperationsError(reply, command.error);
        if (!commandRepository.correctManualBookingPrices)
          return sendPmsOperationsError(
            reply,
            readModelUnavailable("Manual price correction is unavailable."),
          );
        const result = await commandRepository.correctManualBookingPrices(command.value);
        if (!result.ok) return sendPmsOperationalCommandError(reply, result);
        return {
          contractVersion: PMS_OPERATIONS_CONTRACT_VERSION,
          propertyId,
          reservation: redactReservationForActor(result.reservation, request.authContext),
          commandMeta: result.commandMeta,
        } satisfies PmsOperationsCommandResponse;
      },
    );
  }
}

function bookingAcceptanceResponse(propertyId: string, acceptanceMode: "instant" | "request") {
  return {
    contractVersion: "booking-acceptance.v1",
    propertyId,
    acceptanceMode,
    instantBook: acceptanceMode === "instant",
  } as const;
}

function sameDayBookingResponse(
  settings: Awaited<ReturnType<SameDayBookingSettingsPort["find"]>> & {},
) {
  return { contractVersion: "same-day-booking-policy.v1", ...settings } as const;
}

function sameDayBookingInput(body: unknown) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const value = body as Record<string, unknown>;
  if (
    Object.keys(value).length !== 4 ||
    typeof value.commandId !== "string" ||
    !value.commandId.trim() ||
    typeof value.idempotencyKey !== "string" ||
    !value.idempotencyKey.trim() ||
    typeof value.enabled !== "boolean" ||
    !(
      value.cutoffLocalTime === null ||
      (typeof value.cutoffLocalTime === "string" &&
        /^(?:[01]\d|2[0-3]):(?:00|30)$/.test(value.cutoffLocalTime))
    )
  )
    return null;
  return {
    commandId: value.commandId,
    idempotencyKey: value.idempotencyKey,
    enabled: value.enabled,
    cutoffLocalTime: value.cutoffLocalTime as string | null,
  };
}

async function listCalendarReservationsOverlappingStayRange(
  repository: PmsOperationsReadRepository,
  propertyId: string,
  range: { from: string; to: string },
  canReadGuestContact: boolean,
) {
  if (repository.listReservationsOverlappingStayRangeByPropertyId) {
    return repository.listReservationsOverlappingStayRangeByPropertyId(propertyId, {
      ...range,
      canReadGuestContact,
    });
  }

  return repository.listReservationsByPropertyId(propertyId, {
    status: undefined,
    arrivalFrom: range.from,
    arrivalTo: range.to,
    search: undefined,
    canReadGuestContact,
    limit: PMS_RESERVATION_LIST_MAX_LIMIT,
    offset: 0,
  });
}

function paginateReservationResult(
  result: Awaited<ReturnType<PmsOperationsReadRepository["listReservationsByPropertyId"]>>,
  limit: number,
  offset: number,
) {
  return {
    ...result,
    items: result.items.slice(offset, offset + limit),
    total: result.total,
  };
}

async function enforcePmsPropertyAccessPolicy(
  request: FastifyRequest,
  reply: FastifyReply,
  propertyId: string,
  permission: PermissionKey,
  repository: PropertyAccessRepository | undefined,
  allowedRelationships: readonly ResourceRelationship[] = ["owner", "operator", "front_desk"],
): Promise<RequestContext | null> {
  try {
    if (!repository) throw new Error("PMS property access repository is unavailable");
    return await enforcePmsPropertyRoutePolicy(
      request,
      {
        propertyId,
        permission,
        allowedRelationships,
      },
      repository,
    );
  } catch (error) {
    const accessError = toPmsOperationsAccessError(error, request, propertyId);
    if (!accessError) {
      request.log.error({ err: error, propertyId }, "PMS property access check failed");
    }
    sendPmsOperationsError(
      reply,
      accessError ?? readModelUnavailable("PMS property access is unavailable."),
    );
    return null;
  }
}

/**
 * VAY-2525: the AI change card for a check-in, check-out or room move shows room type names, so
 * an AI change (only the change executor mints that delegation) also needs rates read. A mark
 * paid's card (VAY-2532 B2) shows the booking, so it needs reservation read. Staff requests are
 * unchanged.
 */
async function enforceAiChangeCardReads(
  request: FastifyRequest,
  reply: FastifyReply,
  propertyId: string,
  repository: PropertyAccessRepository | undefined,
  permission: "pms.rooms_rates.read" | "pms.reservation.read" = "pms.rooms_rates.read",
): Promise<boolean> {
  if (request.authContext?.delegation?.access !== "change") return true;
  return (
    (await enforcePmsPropertyAccessPolicy(request, reply, propertyId, permission, repository)) !==
    null
  );
}

function enforcePmsOperationsManagePolicy(
  request: FastifyRequest,
  reply: FastifyReply,
  propertyId: string,
  allowedRelationships: readonly ("owner" | "operator" | "front_desk")[] = [
    "owner",
    "operator",
    "front_desk",
  ],
  permission: PermissionKey = "pms.operations.manage",
): boolean {
  try {
    enforceRoutePolicy(request, {
      permission,
      entitlement: {
        product: "pms",
        key: "property-management",
        resource: {
          product: "pms",
          resourceType: "pms_property",
          resourceId: propertyId,
        },
      },
      resource: {
        product: "pms",
        resourceType: "pms_property",
        resourceId: propertyId,
        allowedRelationships,
      },
    });
    return true;
  } catch (error) {
    const contractError = toPmsOperationsAccessError(error, request, propertyId);
    if (!contractError) throw error;
    sendPmsOperationsError(reply, contractError);
    return false;
  }
}

function enforcePmsFinanceManagePolicy(
  request: FastifyRequest,
  reply: FastifyReply,
  propertyId: string,
): boolean {
  try {
    const resource = {
      product: "pms",
      resourceType: "pms_property",
      resourceId: propertyId,
    } as const;
    enforceRoutePolicy(request, {
      permission: "pms.finance.manage",
      entitlement: { product: "booking", key: "direct-booking-finance", resource },
      resource: { ...resource, allowedRelationships: ["owner", "finance_manager"] },
    });
    return true;
  } catch (error) {
    const contractError = toPmsOperationsAccessError(error, request, propertyId);
    if (!contractError) throw error;
    sendPmsOperationsError(reply, contractError);
    return false;
  }
}

function sendInboxSendingPaused(reply: FastifyReply) {
  return sendPmsOperationsError(reply, {
    statusCode: 503,
    code: "inbox_sending_paused",
    category: "side_effect",
    message: "Inbox sending is temporarily paused. This request did not submit new work.",
  });
}

export function sendPmsOperationsError(
  reply: FastifyReply,
  error: PmsOperationsError,
): FastifyReply {
  return reply.status(error.statusCode).send(error);
}

function sendPmsOperationalCommandError(
  reply: FastifyReply,
  result: Exclude<PmsOperationalCommandResult, { ok: true }>,
): FastifyReply {
  return sendPmsOperationsError(reply, {
    statusCode: result.statusCode,
    code: result.code,
    category:
      result.statusCode === 400
        ? "validation"
        : result.statusCode === 403
          ? "authorization"
          : result.statusCode === 404
            ? "not_found"
            : "conflict",
    message: result.message,
  });
}

function sendPmsCheckoutChargeCommandError(
  reply: FastifyReply,
  result: Exclude<PmsCheckoutChargeCommandResult, { ok: true }>,
): FastifyReply {
  return sendPmsOperationsError(reply, {
    statusCode: result.statusCode,
    code: result.code,
    category:
      result.statusCode === 400
        ? "validation"
        : result.statusCode === 404
          ? "not_found"
          : "conflict",
    message: result.message,
  });
}

function sendPmsRoomTypeCommandError(
  reply: FastifyReply,
  result: Exclude<PmsRoomTypeCommandResult, { ok: true }>,
): FastifyReply {
  return sendPmsOperationsError(reply, {
    statusCode: result.statusCode,
    code: result.code,
    category:
      result.statusCode === 400
        ? "validation"
        : result.statusCode === 404
          ? "not_found"
          : "conflict",
    message: result.message,
  });
}

function sendPmsRoomTypeRetireCommandError(
  reply: FastifyReply,
  result: Exclude<PmsRoomTypeRetireCommandResult, { ok: true }>,
): FastifyReply {
  return reply.status(result.statusCode).send({
    statusCode: result.statusCode,
    code: result.code,
    category:
      result.statusCode === 404
        ? "not_found"
        : result.statusCode === 403
          ? "authorization"
          : "conflict",
    message: result.message,
    ...("impact" in result && result.impact ? { impact: result.impact } : {}),
  });
}

function sendPmsRoomBlockCommandError(
  reply: FastifyReply,
  result: Exclude<PmsRoomBlockCommandResult, { ok: true }>,
): FastifyReply {
  return sendPmsOperationsError(reply, {
    statusCode: result.statusCode,
    code: result.code,
    category:
      result.statusCode === 404
        ? "not_found"
        : result.statusCode === 500
          ? "side_effect"
          : "conflict",
    message: result.message,
  });
}

function sendPmsRoomOrderCommandError(
  reply: FastifyReply,
  result: Exclude<PmsRoomOrderCommandResult, { ok: true }>,
): FastifyReply {
  return sendPmsOperationsError(reply, {
    statusCode: result.statusCode,
    code: result.code,
    category: "conflict",
    message: result.message,
  });
}

function originNotAllowed(): PmsOperationsError {
  return {
    statusCode: 403,
    code: "missing_permission",
    category: "authorization",
    message: "PMS operations origin is not allowed.",
  };
}

function sendPmsCheckOutCommandError(
  reply: FastifyReply,
  result: Exclude<PmsCheckOutCommandResult, { ok: true }>,
): FastifyReply {
  return sendPmsOperationsError(reply, {
    statusCode: result.statusCode,
    code: result.code,
    category:
      result.statusCode === 400
        ? "validation"
        : result.statusCode === 404
          ? "not_found"
          : "conflict",
    message: result.message,
  });
}

function sendBookingGuestPiiCommandError(
  reply: FastifyReply,
  result: Exclude<BookingGuestPiiCommandResult | BookingGuestPiiDeleteResult, { ok: true }>,
): FastifyReply {
  return sendPmsOperationsError(reply, {
    statusCode: result.statusCode,
    code: result.code,
    category:
      result.statusCode === 400
        ? "validation"
        : result.statusCode === 404
          ? "not_found"
          : "conflict",
    message: result.message,
  });
}

function reservationNotFoundError(): PmsOperationsError {
  return {
    statusCode: 404,
    code: "reservation_not_found",
    category: "not_found",
    message: "PMS reservation not found.",
  };
}

export function writePmsOperationsCorsHeaders(
  request: FastifyRequest,
  reply: FastifyReply,
  allowedOrigins: string[],
): boolean {
  const origin = request.headers.origin;
  if (!origin) return true;
  if (!allowedOrigins.includes(origin)) return false;
  reply
    .header("Access-Control-Allow-Origin", origin)
    .header("Access-Control-Allow-Headers", "authorization,content-type,idempotency-key,x-hotel-id")
    .header("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS")
    .header("Vary", "Origin");
  return true;
}

function toRoomOrderCommand(
  propertyId: string,
  request: FastifyRequest<{ Body: unknown }>,
): { value: PmsRoomOrderCommand } | { error: PmsOperationsError } {
  const raw = objectBody(request.body);
  if (!raw) return { error: invalidBody("Room reorder body must be an object.") };
  const commandId = stringField(raw.commandId);
  const idempotencyKey = stringField(raw.idempotencyKey);
  const expectedVersion = stringField(raw.expectedVersion);
  if (
    !commandId ||
    !idempotencyKey ||
    !expectedVersion ||
    !Array.isArray(raw.orderedRoomIds) ||
    raw.orderedRoomIds.length === 0 ||
    !raw.orderedRoomIds.every((roomId) => typeof roomId === "string" && roomId.trim())
  ) {
    return {
      error: invalidBody(
        "Room reorder requires commandId, idempotencyKey, expectedVersion, and orderedRoomIds.",
      ),
    };
  }
  const orderedRoomIds = raw.orderedRoomIds.map((roomId) => roomId.trim().toLowerCase());
  if (
    orderedRoomIds.some((roomId) => !isUuid(roomId)) ||
    new Set(orderedRoomIds).size !== orderedRoomIds.length
  ) {
    return { error: invalidBody("orderedRoomIds must contain unique room UUIDs.") };
  }
  return {
    value: {
      propertyId,
      commandId,
      idempotencyKey,
      expectedVersion,
      orderedRoomIds,
      audit: pmsOperationsCommandAudit(request, commandId, "Reorder rooms"),
    },
  };
}

function toRoomBlockCreateCommand(
  propertyId: string,
  request: FastifyRequest<{ Body: unknown }>,
): { value: PmsRoomBlockCreateCommand } | { error: PmsOperationsError } {
  const raw = objectBody(request.body);
  if (!raw) return { error: invalidBody("Room block create body must be an object.") };
  const commandId = stringField(raw.commandId);
  const idempotencyKey = stringField(raw.idempotencyKey);
  const roomTypeId = stringField(raw.roomTypeId);
  const startsOn = stringField(raw.startsOn);
  const endsOn = stringField(raw.endsOn);
  const roomIds = [...new Set(toStringArray(raw.roomIds))];
  if (!commandId || !idempotencyKey || !roomTypeId || !startsOn || !endsOn) {
    return {
      error: invalidBody(
        "Room block create requires commandId, idempotencyKey, roomTypeId, startsOn, and endsOn.",
      ),
    };
  }
  if (!isUuid(roomTypeId) || roomIds.length === 0 || roomIds.some((id) => !isUuid(id))) {
    return { error: invalidBody("Room block create requires valid roomTypeId and roomIds.") };
  }
  if (!isDateOnly(startsOn) || !isDateOnly(endsOn) || startsOn > endsOn) {
    return { error: invalidBody("Room block create requires an ordered date range.") };
  }
  return {
    value: {
      propertyId,
      commandId,
      idempotencyKey,
      roomTypeId,
      roomIds,
      startsOn,
      endsOn,
      reason: typeof raw.reason === "string" ? raw.reason.trim() : "",
      audit: pmsOperationsCommandAudit(request, commandId, "Create room block"),
    },
  };
}

function toRoomBlockUpdateCommand(
  propertyId: string,
  blockId: string,
  request: FastifyRequest<{ Body: unknown }>,
): { value: PmsRoomBlockUpdateCommand } | { error: PmsOperationsError } {
  const raw = objectBody(request.body);
  if (!raw || !isUuid(blockId)) return { error: invalidBody("Room block update is invalid.") };
  const commandId = stringField(raw.commandId);
  const idempotencyKey = stringField(raw.idempotencyKey);
  const expectedVersion = stringField(raw.expectedVersion);
  const startsOn = raw.startsOn === undefined ? undefined : stringField(raw.startsOn);
  const endsOn = raw.endsOn === undefined ? undefined : stringField(raw.endsOn);
  const reason = raw.reason === undefined ? undefined : String(raw.reason).trim();
  if (!commandId || !idempotencyKey || !expectedVersion) {
    return {
      error: invalidBody(
        "Room block update requires commandId, idempotencyKey, and expectedVersion.",
      ),
    };
  }
  if (startsOn === undefined && endsOn === undefined && reason === undefined) {
    return { error: invalidBody("Room block update requires at least one changed field.") };
  }
  if (
    (raw.startsOn !== undefined && (!startsOn || !isDateOnly(startsOn))) ||
    (raw.endsOn !== undefined && (!endsOn || !isDateOnly(endsOn)))
  ) {
    return { error: invalidBody("Room block update requires valid dates.") };
  }
  return {
    value: {
      propertyId,
      blockId,
      commandId,
      idempotencyKey,
      expectedVersion,
      startsOn,
      endsOn,
      reason,
      audit: pmsOperationsCommandAudit(request, commandId, "Update room block"),
    },
  };
}

/** The most blocks one release takes: as many as one block create makes. */
const MAX_RELEASED_BLOCKS = 100;

function toRoomBlockReleaseManyCommand(
  propertyId: string,
  request: FastifyRequest<{ Body: unknown }>,
): { value: PmsRoomBlockReleaseManyCommand } | { error: PmsOperationsError } {
  const raw = objectBody(request.body);
  if (!raw) return { error: invalidBody("Room block release body must be an object.") };
  const commandId = stringField(raw.commandId);
  const idempotencyKey = stringField(raw.idempotencyKey);
  const blockIds = raw.blockIds;
  const expectedVersions = raw.expectedVersions;
  if (
    !commandId ||
    !idempotencyKey ||
    !Array.isArray(blockIds) ||
    !Array.isArray(expectedVersions)
  ) {
    return {
      error: invalidBody(
        "Room block release requires commandId, idempotencyKey, blockIds, and expectedVersions.",
      ),
    };
  }
  if (
    blockIds.length === 0 ||
    blockIds.length > MAX_RELEASED_BLOCKS ||
    expectedVersions.length !== blockIds.length ||
    blockIds.some((id) => typeof id !== "string" || !isUuid(id)) ||
    expectedVersions.some((version) => !stringField(version))
  ) {
    return {
      error: invalidBody(
        `Room block release takes 1 to ${MAX_RELEASED_BLOCKS} block ids, each with its expected version.`,
      ),
    };
  }
  const ids = (blockIds as string[]).map((id) => id.toLowerCase());
  if (new Set(ids).size !== ids.length) {
    return { error: invalidBody("Room block release names a block twice.") };
  }
  return {
    value: {
      propertyId,
      blockIds: ids,
      expectedVersions: expectedVersions.map((version) => stringField(version)!),
      commandId,
      idempotencyKey,
      audit: pmsOperationsCommandAudit(request, commandId, "Release room blocks"),
    },
  };
}

function toRoomBlockReleaseCommand(
  propertyId: string,
  blockId: string,
  request: FastifyRequest<{ Body: unknown }>,
): { value: PmsRoomBlockReleaseCommand } | { error: PmsOperationsError } {
  const raw = objectBody(request.body);
  if (!raw || !isUuid(blockId)) return { error: invalidBody("Room block release is invalid.") };
  const commandId = stringField(raw.commandId);
  const idempotencyKey = stringField(raw.idempotencyKey);
  const expectedVersion = stringField(raw.expectedVersion);
  if (!commandId || !idempotencyKey || !expectedVersion) {
    return {
      error: invalidBody(
        "Room block release requires commandId, idempotencyKey, and expectedVersion.",
      ),
    };
  }
  return {
    value: {
      propertyId,
      blockId,
      commandId,
      idempotencyKey,
      expectedVersion,
      audit: pmsOperationsCommandAudit(request, commandId, "Release room block"),
    },
  };
}

const ROOM_TYPE_UPDATE_FIELDS = new Set([
  "commandId",
  "idempotencyKey",
  "locationAddress",
  "latitude",
  "longitude",
  "locationSource",
  "locationPrecision",
  "locationArea",
  "showMapInDetails",
  "cancellationPolicy",
  "flexibleCancellationType",
  "partialRefundCancelWindowDays",
  "partialRefundAmountPercent",
  "partialRefundTiers",
]);

/** The PATCH's money terms: they rewrite rate plans' cancellation and stay owner-only (VAY-2617). */
const ROOM_TYPE_TERMS_FIELDS = [
  "cancellationPolicy",
  "flexibleCancellationType",
  "partialRefundCancelWindowDays",
  "partialRefundAmountPercent",
  "partialRefundTiers",
] as const;

function changesRoomTypeTerms(body: unknown): boolean {
  return (
    typeof body === "object" &&
    body !== null &&
    ROOM_TYPE_TERMS_FIELDS.some((field) => field in (body as Record<string, unknown>))
  );
}

function toRoomTypeUpdateCommand(
  propertyId: string,
  roomTypeId: string,
  request: FastifyRequest<{ Body: unknown }>,
): { value: PmsRoomTypeUpdateCommand } | { error: PmsOperationsError } {
  const raw = objectBody(request.body);
  if (!raw) return { error: invalidBody("Room type update body must be an object.") };
  if (!isUuid(roomTypeId)) return { error: invalidBody("roomTypeId must be a UUID.") };
  // Refuse fields this command does not store instead of answering 200 without saving them.
  const unsupported = Object.keys(raw).filter((key) => !ROOM_TYPE_UPDATE_FIELDS.has(key));
  if (unsupported.length > 0) {
    const named = unsupported
      .sort()
      .slice(0, 5)
      .map((key) => key.slice(0, 40));
    return {
      error: invalidBody(
        `Room type update does not save ${named.join(", ")}${unsupported.length > 5 ? ", …" : ""}.`,
      ),
    };
  }
  if (!Object.keys(raw).some((key) => key !== "commandId" && key !== "idempotencyKey")) {
    return { error: invalidBody("Room type update has nothing to save.") };
  }

  const commandId = stringField(raw.commandId);
  const idempotencyKey = stringField(raw.idempotencyKey);
  if (!commandId || !idempotencyKey) {
    return { error: invalidBody("Room type update requires commandId and idempotencyKey.") };
  }

  const attributes = roomTypeLocationAttributes(raw, "Room type update");
  if ("error" in attributes) return { error: invalidBody(attributes.error) };
  const cancellationPolicy = roomTypeFlexibleCancellationPolicy(raw, "Room type update", false);
  if ("error" in cancellationPolicy) return { error: invalidBody(cancellationPolicy.error) };

  return {
    value: {
      propertyId,
      roomTypeId,
      commandId,
      idempotencyKey,
      attributes: attributes.value,
      ...(cancellationPolicy.value ? { flexibleCancellationPolicy: cancellationPolicy.value } : {}),
      audit: pmsOperationsCommandAudit(request, commandId, "Update room type location"),
    },
  };
}

function toRoomTypeLifecycleCommand(
  propertyId: string,
  roomTypeId: string,
  request: FastifyRequest<{ Body: unknown }>,
  reason: string,
): { value: PmsRoomTypeDuplicateCommand } | { error: PmsOperationsError } {
  const raw = objectBody(request.body);
  if (!raw || !isUuid(roomTypeId)) {
    return { error: invalidBody("Room type lifecycle command requires a roomTypeId and body.") };
  }
  const commandId = stringField(raw.commandId);
  const idempotencyKey = stringField(raw.idempotencyKey);
  const expectedVersion = stringField(raw.expectedVersion);
  if (!commandId || !idempotencyKey || !expectedVersion) {
    return {
      error: invalidBody(
        "Room type lifecycle command requires commandId, idempotencyKey, and expectedVersion.",
      ),
    };
  }
  return {
    value: {
      propertyId,
      roomTypeId,
      commandId,
      idempotencyKey,
      expectedVersion,
      audit: pmsOperationsCommandAudit(request, commandId, reason),
    },
  };
}

function roomTypeFlexibleCancellationPolicy(
  raw: Record<string, unknown>,
  action: string,
  includeDefault: boolean,
): { value?: PmsJsonRecord } | { error: string } {
  const cancellationFields = [
    "cancellationPolicy",
    "flexibleCancellationType",
    "partialRefundCancelWindowDays",
    "partialRefundAmountPercent",
    "partialRefundTiers",
  ];
  if (!includeDefault && !cancellationFields.some((key) => Object.hasOwn(raw, key))) {
    return { value: undefined };
  }

  const cancellationType = raw.flexibleCancellationType ?? (includeDefault ? "free" : undefined);
  if (cancellationType !== "free" && cancellationType !== "partial_refund") {
    return { error: `${action} flexibleCancellationType must be free or partial_refund.` };
  }

  const tiers: Array<{ minDaysBeforeCheckIn: number; refundPercent: number }> = [];
  const rawTiers = raw.partialRefundTiers ?? [];
  if (!Array.isArray(rawTiers) || rawTiers.length > 10) {
    return { error: `${action} partialRefundTiers must be an array of at most 10 tiers.` };
  }
  const seenDays = new Set<number>();
  for (const [index, item] of rawTiers.entries()) {
    const tier = objectBody(item);
    const days = tier ? optionalNonNegativeInteger(tier.minDaysBeforeCheckIn) : undefined;
    const percent = tier ? optionalNonNegativeInteger(tier.refundPercent) : undefined;
    if (
      !tier ||
      days === undefined ||
      days > 365 ||
      percent === undefined ||
      percent > 100 ||
      seenDays.has(days)
    ) {
      return { error: `${action} partialRefundTiers entry ${index + 1} is invalid.` };
    }
    seenDays.add(days);
    tiers.push({ minDaysBeforeCheckIn: days, refundPercent: percent });
  }
  tiers.sort((left, right) => right.minDaysBeforeCheckIn - left.minDaysBeforeCheckIn);
  if (cancellationType === "partial_refund" && tiers.length === 0) {
    return { error: "Partial refund requires at least one refund tier." };
  }

  const windowDays = optionalNonNegativeInteger(raw.partialRefundCancelWindowDays) ?? 30;
  const amountPercent = optionalNonNegativeInteger(raw.partialRefundAmountPercent) ?? 50;
  if (windowDays < 1 || windowDays > 365 || amountPercent < 1 || amountPercent > 99) {
    return { error: `${action} partial-refund defaults are invalid.` };
  }
  const text = optionalStringField(raw.cancellationPolicy);
  if (
    cancellationType === "free" &&
    tiers.length === 0 &&
    (text === undefined || text === DEFAULT_FLEXIBLE_CANCELLATION_POLICY.text)
  ) {
    return {
      value: {
        ...DEFAULT_FLEXIBLE_CANCELLATION_POLICY,
        partialRefundCancelWindowDays: windowDays,
        partialRefundAmountPercent: amountPercent,
      },
    };
  }
  return {
    value: {
      kind: "flexible",
      text: optionalStringField(raw.cancellationPolicy) ?? "Free until 7 days before",
      flexibleCancellationType: cancellationType,
      partialRefundCancelWindowDays: windowDays,
      partialRefundAmountPercent: amountPercent,
      partialRefundTiers: tiers,
    },
  };
}

function roomTypeLocationAttributes(
  raw: Record<string, unknown>,
  action: string,
): { value: Record<string, string | number | boolean | null> } | { error: string } {
  const attributes: Record<string, string | number | boolean | null> = {};
  if (Object.hasOwn(raw, "locationAddress")) {
    const value = raw.locationAddress;
    const address = nullableStringField(value);
    if (value !== null && value !== "" && address === undefined) {
      return { error: `${action} locationAddress must be a string or null.` };
    }
    attributes.locationAddress = address ?? null;
  }

  const latitude = optionalCoordinate(raw.latitude, "latitude", -90, 90, action);
  if ("error" in latitude) return latitude;
  if (latitude.present) attributes.latitude = latitude.value;

  const longitude = optionalCoordinate(raw.longitude, "longitude", -180, 180, action);
  if ("error" in longitude) return longitude;
  if (longitude.present) attributes.longitude = longitude.value;

  // How guests see the room's place (VAY-2321): at the property or its own, exact or as an area.
  for (const [field, allowed] of [
    ["locationSource", ["property", "custom"]],
    ["locationPrecision", ["exact", "approximate"]],
  ] as const) {
    if (!Object.hasOwn(raw, field)) continue;
    const value = raw[field];
    if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
      return { error: `${action} ${field} must be ${allowed.join(" or ")}.` };
    }
    attributes[field] = value;
  }
  if (Object.hasOwn(raw, "locationArea")) {
    const value = raw.locationArea;
    const area = nullableStringField(value);
    if ((value !== null && value !== "" && area === undefined) || (area && area.length > 120)) {
      return { error: `${action} locationArea must be text of at most 120 characters, or null.` };
    }
    attributes.locationArea = area ?? null;
  }
  if (Object.hasOwn(raw, "showMapInDetails")) {
    if (typeof raw.showMapInDetails !== "boolean") {
      return { error: `${action} showMapInDetails must be true or false.` };
    }
    attributes.showMapInDetails = raw.showMapInDetails;
  }

  return { value: attributes };
}

function optionalCoordinate(
  value: unknown,
  field: "latitude" | "longitude",
  min: number,
  max: number,
  action: string,
): { present: false } | { present: true; value: number | null } | { error: string } {
  if (value === undefined) return { present: false };
  if (value === null || value === "") return { present: true, value: null };
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    return { error: `${action} ${field} must be between ${min} and ${max}.` };
  }
  return { present: true, value: parsed };
}

function toCheckoutChargeMarkPaidCommandMetadata(body: PmsCheckoutChargeMarkPaidBody):
  | {
      value: {
        commandId: string;
        idempotencyKey: string;
      };
    }
  | { error: PmsOperationsError } {
  const raw = objectBody(body);
  if (!raw) return { error: invalidBody("Checkout charge mark-paid body must be an object.") };
  const commandId = nonEmptyString(raw.commandId);
  const idempotencyKey = nonEmptyString(raw.idempotencyKey);
  if (!commandId || !idempotencyKey) {
    return { error: invalidBody("Checkout charge mark-paid requires command metadata.") };
  }

  return {
    value: {
      commandId,
      idempotencyKey,
    },
  };
}

function toCheckoutChargeCreateCommand(
  propertyId: string,
  guestBookingId: string,
  request: FastifyRequest<{ Body: unknown }>,
): { value: PmsCheckoutChargeCreateCommand } | { error: PmsOperationsError } {
  const metadata = toCheckoutChargeCommandMetadata(request.body, "Checkout charge create");
  if ("error" in metadata) return metadata;
  const raw = metadata.body;
  const assignmentId = optionalStringField(raw.assignmentId);
  const label = stringField(raw.label);
  const amountDecimal = stringField(raw.amountDecimal) ?? stringField(raw.amount);
  const currency = stringField(raw.currency)?.toUpperCase();

  if (assignmentId && !isUuid(assignmentId)) {
    return { error: invalidBody("assignmentId must be a UUID.") };
  }
  if (!label || label.length > 200) {
    return { error: invalidBody("Checkout charge create requires a label up to 200 characters.") };
  }
  if (!amountDecimal || !isMoneyAmount(amountDecimal)) {
    return { error: invalidBody("Checkout charge create requires a valid amountDecimal.") };
  }
  if (!currency || !/^[A-Z]{3}$/.test(currency)) {
    return { error: invalidBody("Checkout charge create requires a three-letter currency.") };
  }

  return {
    value: {
      propertyId,
      guestBookingId,
      commandId: metadata.value.commandId,
      idempotencyKey: metadata.value.idempotencyKey,
      assignmentId,
      label,
      amountDecimal,
      currency,
      audit: pmsOperationsCommandAudit(request, metadata.value.commandId, "Create checkout charge"),
    },
  };
}

function toCheckoutChargeWaiveCommand(
  propertyId: string,
  guestBookingId: string,
  chargeId: string,
  request: FastifyRequest<{ Body: unknown }>,
): { value: PmsCheckoutChargeWaiveCommand } | { error: PmsOperationsError } {
  if (!isUuid(chargeId)) return { error: invalidBody("chargeId must be a UUID.") };
  const metadata = toCheckoutChargeCommandMetadata(request.body, "Checkout charge waive");
  if ("error" in metadata) return metadata;

  return {
    value: {
      propertyId,
      guestBookingId,
      chargeId,
      commandId: metadata.value.commandId,
      idempotencyKey: metadata.value.idempotencyKey,
      reason: optionalStringField(metadata.body.reason),
      audit: pmsOperationsCommandAudit(request, metadata.value.commandId, "Waive checkout charge"),
    },
  };
}

function toCheckoutChargeCommandMetadata(
  body: unknown,
  commandName: string,
):
  | {
      body: Record<string, unknown>;
      value: { commandId: string; idempotencyKey: string };
    }
  | { error: PmsOperationsError } {
  const raw = objectBody(body);
  if (!raw) return { error: invalidBody(`${commandName} body must be an object.`) };
  const commandId = stringField(raw.commandId);
  const idempotencyKey = stringField(raw.idempotencyKey);
  if (!commandId || !idempotencyKey) {
    return { error: invalidBody(`${commandName} requires commandId and idempotencyKey.`) };
  }
  return { body: raw, value: { commandId, idempotencyKey } };
}

function isMoneyAmount(value: string): boolean {
  return /^(0|[1-9]\d{0,12})(\.\d{1,2})?$/.test(value);
}

function invalidBody(message: string): PmsOperationsError {
  return {
    statusCode: 400,
    code: "invalid_body",
    category: "validation",
    message,
  };
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function actorDisplayName(actor: RequestActor): string {
  return actor.name?.trim() || actor.email;
}

function toPrivateNoteCreateCommand(
  propertyId: string,
  guestBookingId: string,
  request: FastifyRequest<{ Body: unknown }>,
): { value: PmsPrivateNoteCreateCommand } | { error: PmsOperationsError } {
  const body = objectBody(request.body);
  if (!body) return { error: invalidBody("Private note create body must be an object.") };

  const commandId = stringField(body.commandId);
  const idempotencyKey = stringField(body.idempotencyKey);
  const noteBody = stringField(body.body);
  if (!commandId || !idempotencyKey || !noteBody) {
    return {
      error: invalidBody("Private note create requires commandId, idempotencyKey, and body."),
    };
  }

  if (noteBody.length > 5000) {
    return { error: invalidBody("Private note body cannot exceed 5000 characters.") };
  }

  const context = request.authContext!;
  return {
    value: {
      propertyId,
      guestBookingId,
      commandId,
      idempotencyKey,
      body: noteBody,
      actorUserId: context.actor.internalUserId,
      authorDisplayName: actorDisplayName(context.actor),
    },
  };
}

function toOperationalTemplateUpdateCommand(
  propertyId: string,
  templateKind: PmsOperationalTemplateKind,
  request: FastifyRequest<{ Body: unknown }>,
): { value: PmsOperationalTemplateUpdateCommand } | { error: PmsOperationsError } {
  const body = objectBody(request.body);
  if (!body) return { error: invalidBody("Template update body must be an object.") };

  const commandId = stringField(body.commandId);
  const idempotencyKey = stringField(body.idempotencyKey);
  if (!commandId || !idempotencyKey) {
    return { error: invalidBody("Template update requires commandId and idempotencyKey.") };
  }

  const steps = toOperationalTemplateSteps(body.steps, templateKind);
  if ("error" in steps) return steps;

  return {
    value: {
      propertyId,
      templateKind,
      commandId,
      idempotencyKey,
      steps: steps.value,
      actorUserId: request.authContext!.actor.internalUserId,
    },
  };
}

const TEMPLATE_STEP_TEXT_FIELDS = {
  check_in_checklist: { prompt: 500 },
  check_out_inspection: { okLabel: 60, negativeLabel: 60, notePrompt: 200 },
} as const satisfies Record<PmsOperationalTemplateKind, Record<string, number>>;

function toOperationalTemplateSteps(
  value: unknown,
  templateKind: PmsOperationalTemplateKind,
): { value: PmsTemplateStep[] } | { error: PmsOperationsError } {
  if (!Array.isArray(value)) {
    return { error: invalidBody("Template steps must be an array.") };
  }
  if (value.length > 50) {
    return { error: invalidBody("Template steps cannot exceed 50 items.") };
  }

  const steps: PmsTemplateStep[] = [];
  const seenStepIds = new Set<string>();
  for (const [index, item] of value.entries()) {
    const raw = objectBody(item);
    if (!raw) {
      return { error: invalidBody(`Template step ${index + 1} must be an object.`) };
    }

    const stepId = stringField(raw.stepId);
    const label = stringField(raw.label);
    if (!stepId) {
      return { error: invalidBody(`Template step ${index + 1} requires stepId.`) };
    }
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,99}$/.test(stepId)) {
      return {
        error: invalidBody(
          `Template step ${index + 1} stepId must use letters, numbers, dots, underscores, colons, or hyphens.`,
        ),
      };
    }
    if (seenStepIds.has(stepId)) {
      return { error: invalidBody(`Template stepId ${stepId} is duplicated.`) };
    }
    if (!label) {
      return { error: invalidBody(`Template step ${index + 1} requires label.`) };
    }
    if (label.length > 200) {
      return {
        error: invalidBody(`Template step ${index + 1} label cannot exceed 200 characters.`),
      };
    }
    if (raw.required !== undefined && typeof raw.required !== "boolean") {
      return { error: invalidBody(`Template step ${index + 1} required must be a boolean.`) };
    }

    const step: PmsTemplateStep = { stepId, label, required: raw.required === true };
    const textFields: Record<string, number> = TEMPLATE_STEP_TEXT_FIELDS[templateKind];
    const allowed = new Set(["stepId", "label", "required", ...Object.keys(textFields)]);
    if (templateKind === "check_in_checklist") allowed.add("type");
    // Refuse what this template does not store instead of answering 200 without it.
    const unsupported = Object.keys(raw).filter((key) => !allowed.has(key));
    if (unsupported.length > 0) {
      return {
        error: invalidBody(
          `Template step ${index + 1} does not save ${unsupported
            .sort()
            .slice(0, 5)
            .map((key) => key.slice(0, 40))
            .join(", ")}.`,
        ),
      };
    }
    for (const [field, maxLength] of Object.entries(textFields)) {
      const text = raw[field];
      if (text === undefined) continue;
      if (typeof text !== "string" || text.length > maxLength) {
        return {
          error: invalidBody(
            `Template step ${index + 1} ${field} must be text of at most ${maxLength} characters.`,
          ),
        };
      }
      if (text.trim()) Object.assign(step, { [field]: text.trim() });
    }
    if (raw.type !== undefined) {
      if (raw.type !== "checkbox" && raw.type !== "text" && raw.type !== "amount") {
        return {
          error: invalidBody(`Template step ${index + 1} type must be checkbox, text or amount.`),
        };
      }
      step.type = raw.type;
    }

    seenStepIds.add(stepId);
    steps.push(step);
  }

  return { value: steps };
}

function toPrivateNoteDeleteCommand(
  propertyId: string,
  guestBookingId: string,
  noteId: string,
  request: FastifyRequest<{ Body: unknown }>,
): { value: PmsPrivateNoteDeleteCommand } | { error: PmsOperationsError } {
  if (!isUuid(noteId)) return { error: invalidBody("noteId must be a UUID.") };

  const body = objectBody(request.body);
  if (!body) return { error: invalidBody("Private note delete body must be an object.") };

  const commandId = stringField(body.commandId);
  const idempotencyKey = stringField(body.idempotencyKey);
  if (!commandId || !idempotencyKey) {
    return {
      error: invalidBody("Private note delete requires commandId and idempotencyKey."),
    };
  }
  const expectedEditedAt = body.expectedEditedAt;
  if (
    expectedEditedAt !== undefined &&
    expectedEditedAt !== null &&
    (typeof expectedEditedAt !== "string" || !isCanonicalInboxInstant(expectedEditedAt))
  ) {
    return { error: invalidBody("expectedEditedAt must be null or a UTC time with milliseconds.") };
  }

  return {
    value: {
      propertyId,
      guestBookingId,
      noteId,
      commandId,
      idempotencyKey,
      ...(expectedEditedAt !== undefined ? { expectedEditedAt } : {}),
      actorUserId: request.authContext!.actor.internalUserId,
    },
  };
}

function toPrivateNoteUpdateCommand(
  propertyId: string,
  guestBookingId: string,
  noteId: string,
  request: FastifyRequest<{ Body: unknown }>,
): { value: PmsPrivateNoteUpdateCommand } | { error: PmsOperationsError } {
  if (!isUuid(noteId)) return { error: invalidBody("noteId must be a UUID.") };
  const body = objectBody(request.body);
  const commandId = body && stringField(body.commandId);
  const idempotencyKey = body && stringField(body.idempotencyKey);
  const noteBody = body && stringField(body.body);
  if (!commandId || !idempotencyKey || !noteBody) {
    return {
      error: invalidBody("Private note update requires commandId, idempotencyKey, and body."),
    };
  }
  if (noteBody.length > 5000) {
    return { error: invalidBody("Private note body cannot exceed 5000 characters.") };
  }
  const context = request.authContext!;
  return {
    value: {
      propertyId,
      guestBookingId,
      noteId,
      commandId,
      idempotencyKey,
      body: noteBody,
      actorUserId: context.actor.internalUserId,
      editorDisplayName: actorDisplayName(context.actor),
    },
  };
}

function toAdditionalGuestCreateCommand(
  propertyId: string,
  guestBookingId: string,
  request: FastifyRequest<{ Body: unknown }>,
): { value: BookingAdditionalGuestCreateCommand } | { error: PmsOperationsError } {
  const metadata = toBookingGuestPiiCommandMetadata(request.body, "Additional guest create");
  if ("error" in metadata) return metadata;
  const guest = toAdditionalGuestInput(metadata.body.guest, true);
  if ("error" in guest) return guest;

  return {
    value: {
      propertyId,
      guestBookingId,
      commandId: metadata.value.commandId,
      idempotencyKey: metadata.value.idempotencyKey,
      guest: guest.value,
      audit: bookingGuestPiiAudit(request, metadata.value.commandId, "Create additional guest"),
    },
  };
}

function toPrimaryGuestNationalityCorrectionCommand(
  propertyId: string,
  guestBookingId: string,
  request: FastifyRequest<{ Body: unknown }>,
): { value: BookingPrimaryGuestNationalityCorrectionCommand } | { error: PmsOperationsError } {
  const metadata = toBookingGuestPiiCommandMetadata(
    request.body,
    "Primary guest nationality correction",
  );
  if ("error" in metadata) return metadata;
  const countryCode = stringField(metadata.body.countryCode);
  if (!countryCode) {
    return { error: invalidBody("Primary guest nationality correction requires countryCode.") };
  }
  return {
    value: {
      propertyId,
      guestBookingId,
      commandId: metadata.value.commandId,
      idempotencyKey: metadata.value.idempotencyKey,
      countryCode,
      audit: bookingGuestPiiAudit(
        request,
        metadata.value.commandId,
        "Correct primary guest nationality",
      ),
    },
  };
}

function toAdditionalGuestUpdateCommand(
  propertyId: string,
  guestBookingId: string,
  guestId: string,
  request: FastifyRequest<{ Body: unknown }>,
): { value: BookingAdditionalGuestUpdateCommand } | { error: PmsOperationsError } {
  if (!isUuid(guestId)) return { error: invalidBody("guestId must be a UUID.") };

  const metadata = toBookingGuestPiiCommandMetadata(request.body, "Additional guest update");
  if ("error" in metadata) return metadata;
  const guest = toAdditionalGuestInput(metadata.body.guest, false);
  if ("error" in guest) return guest;

  return {
    value: {
      propertyId,
      guestBookingId,
      guestId,
      commandId: metadata.value.commandId,
      idempotencyKey: metadata.value.idempotencyKey,
      guest: guest.value,
      audit: bookingGuestPiiAudit(request, metadata.value.commandId, "Update additional guest"),
    },
  };
}

function toAdditionalGuestDeleteCommand(
  propertyId: string,
  guestBookingId: string,
  guestId: string,
  request: FastifyRequest<{ Body: unknown }>,
): { value: BookingAdditionalGuestDeleteCommand } | { error: PmsOperationsError } {
  if (!isUuid(guestId)) return { error: invalidBody("guestId must be a UUID.") };

  const metadata = toBookingGuestPiiCommandMetadata(request.body, "Additional guest delete");
  if ("error" in metadata) return metadata;

  return {
    value: {
      propertyId,
      guestBookingId,
      guestId,
      commandId: metadata.value.commandId,
      idempotencyKey: metadata.value.idempotencyKey,
      audit: bookingGuestPiiAudit(request, metadata.value.commandId, "Delete additional guest"),
    },
  };
}

function toBookingGuestPiiCommandMetadata(
  body: unknown,
  commandName: string,
):
  | {
      body: Record<string, unknown>;
      value: { commandId: string; idempotencyKey: string };
    }
  | { error: PmsOperationsError } {
  const raw = objectBody(body);
  if (!raw) return { error: invalidBody(`${commandName} body must be an object.`) };
  const commandId = stringField(raw.commandId);
  const idempotencyKey = stringField(raw.idempotencyKey);
  if (!commandId || !idempotencyKey) {
    return { error: invalidBody(`${commandName} requires commandId and idempotencyKey.`) };
  }
  return { body: raw, value: { commandId, idempotencyKey } };
}

function toAdditionalGuestInput(
  value: unknown,
  requireNames: boolean,
): { value: BookingAdditionalGuestInput } | { error: PmsOperationsError } {
  const raw = objectBody(value);
  if (!raw) return { error: invalidBody("Additional guest payload must include a guest object.") };

  const guest: BookingAdditionalGuestInput = {
    firstName: stringField(raw.firstName) ?? "",
    lastName: stringField(raw.lastName) ?? "",
    email: nullableStringField(raw.email),
    phone: nullableStringField(raw.phone),
    countryCode: nullableStringField(raw.countryCode),
    arrivalTime: nullableStringField(raw.arrivalTime),
    specialRequests: nullableStringField(raw.specialRequests),
  };

  if (requireNames && (!guest.firstName || !guest.lastName)) {
    return { error: invalidBody("Additional guest requires firstName and lastName.") };
  }
  if (!requireNames) {
    const suppliedKeys = Object.keys(raw).filter((key) =>
      [
        "firstName",
        "lastName",
        "email",
        "phone",
        "countryCode",
        "arrivalTime",
        "specialRequests",
      ].includes(key),
    );
    if (suppliedKeys.length === 0) {
      return { error: invalidBody("Additional guest update requires at least one guest field.") };
    }
    return {
      value: Object.fromEntries(
        Object.entries(guest).filter(([key]) => suppliedKeys.includes(key)),
      ) as BookingAdditionalGuestInput,
    };
  }

  return { value: guest };
}

function objectBody(body: unknown): Record<string, unknown> | undefined {
  return body && typeof body === "object" && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : undefined;
}

async function withAdditionalGuestProjection(
  reservation: PmsOperationalReservation,
  bookingGuestPiiPort: BookingGuestPiiPort | undefined,
  propertyId: string,
  guestBookingId: string,
  canReadGuestContact: boolean,
): Promise<PmsOperationalReservationDetail> {
  if (!bookingGuestPiiPort)
    return applyAdditionalGuestProjection(reservation, null, canReadGuestContact);
  const projection = await bookingGuestPiiPort.listGuestPiiForPmsOperations({
    propertyId,
    guestBookingId,
    canReadGuestContact,
  });
  return applyAdditionalGuestProjection(reservation, projection, canReadGuestContact);
}

async function reservationWithAdditionalGuestProjection(
  repository: PmsOperationsReadRepository,
  propertyId: string,
  guestBookingId: string,
  projection: BookingGuestPiiProjection,
): Promise<PmsOperationalReservationDetail | null> {
  const reservation = await repository.findReservationByGuestBookingId(
    propertyId,
    guestBookingId,
    true,
  );
  return reservation ? applyAdditionalGuestProjection(reservation, projection, true) : null;
}

function applyAdditionalGuestProjection(
  reservation: PmsOperationalReservation,
  projection: BookingGuestPiiProjection | null,
  canReadGuestContact: boolean,
): PmsOperationalReservationDetail {
  const primaryGuest = projection?.primaryGuest;
  const canExposeGuestContact =
    canReadGuestContact &&
    reservation.primaryGuest.email !== HIDDEN_GUEST_CONTACT &&
    reservation.primaryGuest.phone !== HIDDEN_GUEST_CONTACT;
  const visiblePrimaryGuest = canExposeGuestContact
    ? (primaryGuest ?? reservation.primaryGuest)
    : redactGuestContact(primaryGuest ?? reservation.primaryGuest);
  return {
    ...reservation,
    primaryGuest: primaryGuest
      ? {
          displayName: visiblePrimaryGuest.displayName,
          email: visiblePrimaryGuest.email,
          phone: visiblePrimaryGuest.phone,
          countryCode: visiblePrimaryGuest.countryCode,
          specialRequests: visiblePrimaryGuest.specialRequests,
          countryCodeRaw: primaryGuest.countryCodeRaw,
          countryCodeReviewRequired: primaryGuest.countryCodeReviewRequired,
        }
      : {
          ...visiblePrimaryGuest,
          countryCodeRaw: null,
          countryCodeReviewRequired: false,
        },
    additionalGuestCount: projection?.additionalGuests.length ?? reservation.additionalGuestCount,
    additionalGuests:
      projection?.additionalGuests.map((guest) =>
        canExposeGuestContact ? guest : redactGuestContact(guest),
      ) ?? [],
  };
}

// The Stripe fee, Vayada commission and net payout are Financials data, not desk data (VAY-2152).
// Guest email and phone need guest contact access: staff without it run these commands (VAY-2498).
function redactReservationForActor<T extends PmsOperationalReservation>(
  reservation: T,
  context: RequestContext | null | undefined,
): T {
  let visible = reservation;
  if (reservation.payment?.breakdown && !(context && hasPermission(context, "pms.finance.read"))) {
    const payment = { ...reservation.payment };
    delete payment.breakdown;
    visible = { ...visible, payment };
  }
  if (context && hasPermission(context, "pms.guest_contact.read")) return visible;
  const additionalGuests = (visible as unknown as Partial<PmsOperationalReservationDetail>)
    .additionalGuests;
  return {
    ...visible,
    ...(visible.primaryGuest ? { primaryGuest: redactGuestContact(visible.primaryGuest) } : {}),
    ...(additionalGuests ? { additionalGuests: additionalGuests.map(redactGuestContact) } : {}),
  };
}

function guestForActor<T extends { email: string | null; phone: string | null }>(
  guest: T,
  context: RequestContext | null | undefined,
): T {
  return context && hasPermission(context, "pms.guest_contact.read")
    ? guest
    : redactGuestContact(guest);
}

function redactReservationGuestContact(
  reservation: PmsOperationalReservation,
): PmsOperationalReservation {
  return { ...reservation, primaryGuest: redactGuestContact(reservation.primaryGuest) };
}

function redactGuestContact<T extends { email: string | null; phone: string | null }>(guest: T): T {
  return { ...guest, email: HIDDEN_GUEST_CONTACT, phone: HIDDEN_GUEST_CONTACT };
}

function readModelUnavailable(message: string): PmsOperationsError {
  return {
    statusCode: 500,
    code: "read_model_unavailable",
    category: "read_model",
    message,
  };
}

function propertyNotFound(propertyId: string): PmsOperationsError {
  return {
    statusCode: 404,
    code: "property_not_found",
    category: "not_found",
    message: `PMS property ${propertyId} was not found.`,
  };
}

function missingOriginPermission(): PmsOperationsError {
  return {
    statusCode: 403,
    code: "missing_permission",
    category: "authorization",
    message: "PMS operations origin is not allowed.",
  };
}

function shuffleHistoryPage(
  query: PmsShuffleHistoryQuery,
):
  | { value: { limit?: number; before?: { occurredAt: string; shuffleId: string } } }
  | { error: PmsOperationsError } {
  if (Object.keys(query).some((key) => !["limit", "cursor"].includes(key)))
    return { error: invalidQuery("Shuffle history query is invalid.") };
  const limit = query.limit === undefined ? undefined : Number(query.limit);
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 100))
    return { error: invalidQuery("Shuffle history limit must be between 1 and 100.") };
  let before: { occurredAt: string; shuffleId: string } | undefined;
  if (query.cursor !== undefined) {
    try {
      const decoded = Buffer.from(query.cursor, "base64url").toString("utf8");
      if (Buffer.from(decoded).toString("base64url") !== query.cursor) throw new Error();
      const parsed: unknown = JSON.parse(decoded);
      if (
        !parsed ||
        typeof parsed !== "object" ||
        Array.isArray(parsed) ||
        Object.keys(parsed).sort().join(",") !== "occurredAt,shuffleId" ||
        typeof (parsed as Record<string, unknown>)["occurredAt"] !== "string" ||
        typeof (parsed as Record<string, unknown>)["shuffleId"] !== "string" ||
        !isShuffleCursorTime((parsed as Record<string, string>)["occurredAt"]) ||
        !isShuffleCursorId((parsed as Record<string, string>)["shuffleId"])
      )
        throw new Error();
      before = parsed as { occurredAt: string; shuffleId: string };
    } catch {
      return { error: invalidQuery("Shuffle history cursor is invalid.") };
    }
  }
  return { value: { ...(limit === undefined ? {} : { limit }), ...(before ? { before } : {}) } };
}

function isShuffleCursorTime(value: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(value) &&
    new Date(value).toISOString() === `${value.slice(0, 23)}Z`
  );
}

function isShuffleCursorId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function encodeShuffleCursor(cursor: { occurredAt: string; shuffleId: string }): string {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

function parseInboxListQuery(query: PmsInboxListQuery):
  | {
      value: {
        attentionState?: "needs_attention" | "follow_up" | "done";
        unread?: boolean;
        channel?: "ota" | "email" | "instagram";
        assignee?: string;
        search?: string;
        limit: number;
        cursor?: string;
      };
    }
  | { error: PmsOperationsError } {
  const allowed = ["attentionState", "unread", "channel", "assignee", "search", "limit", "cursor"];
  if (Object.keys(query).some((key) => !allowed.includes(key)))
    return { error: invalidQuery("Inbox thread query is invalid.") };
  if (
    query.attentionState !== undefined &&
    (typeof query.attentionState !== "string" ||
      !["needs_attention", "follow_up", "done"].includes(query.attentionState))
  )
    return { error: invalidQuery("Inbox attentionState is invalid.") };
  if (
    query.unread !== undefined &&
    (typeof query.unread !== "string" || (query.unread !== "true" && query.unread !== "false"))
  )
    return { error: invalidQuery("Inbox unread filter is invalid.") };
  if (
    query.channel !== undefined &&
    (typeof query.channel !== "string" || !["ota", "email", "instagram"].includes(query.channel))
  )
    return { error: invalidQuery("Inbox channel filter is invalid.") };
  const limit =
    query.limit === undefined ? 25 : typeof query.limit === "string" ? Number(query.limit) : NaN;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
    return { error: invalidQuery("Inbox limit must be between 1 and 100.") };
  const assignee =
    typeof query.assignee === "string" ? boundedText(query.assignee, 200) : undefined;
  const search = typeof query.search === "string" ? boundedText(query.search, 200) : undefined;
  const cursor = typeof query.cursor === "string" ? boundedText(query.cursor, 4096) : undefined;
  if (
    (query.assignee !== undefined && !assignee) ||
    (query.search !== undefined && !search) ||
    (query.cursor !== undefined && !cursor)
  )
    return { error: invalidQuery("Inbox thread query is invalid.") };
  return {
    value: {
      limit,
      ...(query.attentionState !== undefined
        ? { attentionState: query.attentionState as "needs_attention" | "follow_up" | "done" }
        : {}),
      ...(query.unread !== undefined ? { unread: query.unread === "true" } : {}),
      ...(query.channel !== undefined
        ? { channel: query.channel as "ota" | "email" | "instagram" }
        : {}),
      ...(assignee ? { assignee } : {}),
      ...(search ? { search } : {}),
      ...(cursor ? { cursor } : {}),
    },
  };
}

function parseInboxDetailQuery(
  query: PmsInboxDetailQuery,
): { value: { messageLimit: number; before?: string } } | { error: PmsOperationsError } {
  if (Object.keys(query).some((key) => key !== "messageLimit" && key !== "before"))
    return { error: invalidQuery("Inbox thread detail query is invalid.") };
  const messageLimit =
    query.messageLimit === undefined
      ? 50
      : typeof query.messageLimit === "string"
        ? Number(query.messageLimit)
        : NaN;
  const before = typeof query.before === "string" ? boundedText(query.before, 4096) : undefined;
  if (
    !Number.isSafeInteger(messageLimit) ||
    messageLimit < 1 ||
    messageLimit > 100 ||
    (query.before !== undefined && !before)
  )
    return { error: invalidQuery("Inbox thread detail query is invalid.") };
  return { value: { messageLimit, ...(before ? { before } : {}) } };
}

function parseInboxMarkRead(
  request: FastifyRequest<{ Body: unknown }>,
):
  | { value: { idempotencyKey: string; readThroughMessageId: string } }
  | { error: PmsOperationsError } {
  const body = objectBody(request.body);
  const idempotencyKey = singleIdempotencyKey(request);
  const readThroughMessageId =
    body && typeof body.readThroughMessageId === "string"
      ? boundedText(body.readThroughMessageId, 200)
      : undefined;
  if (!body || Object.keys(body).length !== 1 || !idempotencyKey || !readThroughMessageId)
    return {
      error: {
        statusCode: 400,
        code: "validation_failed",
        category: "validation",
        message: "Mark read requires an idempotency key and read-through message.",
      },
    };
  return { value: { idempotencyKey, readThroughMessageId } };
}

function parseInboxStartDirectEmail(
  request: FastifyRequest<{ Body: unknown }>,
): { value: { bookingId: string; idempotencyKey: string } } | { error: PmsOperationsError } {
  const body = objectBody(request.body);
  const idempotencyKey = singleIdempotencyKey(request);
  const bookingId = body && typeof body.bookingId === "string" ? body.bookingId : undefined;
  if (
    !body ||
    Object.keys(body).length !== 1 ||
    !idempotencyKey ||
    !bookingId ||
    !isUuid(bookingId)
  )
    return {
      error: invalidInboxStaffCommand("Direct-email thread request is invalid."),
    };
  return { value: { bookingId, idempotencyKey } };
}

function parseInboxTriage(
  request: FastifyRequest<{ Body: unknown }>,
  action: PmsInboxTriageAction,
):
  | {
      value: {
        idempotencyKey: string;
        expectedThreadVersion: number;
        followUpAt: string | null;
      };
    }
  | { error: PmsOperationsError } {
  const body = objectBody(request.body);
  const idempotencyKey = singleIdempotencyKey(request);
  const expectedKeys =
    action === "follow_up" ? ["expectedThreadVersion", "followUpAt"] : ["expectedThreadVersion"];
  const expectedThreadVersion = body?.expectedThreadVersion;
  const followUpAt = action === "follow_up" ? body?.followUpAt : null;
  if (
    !body ||
    Object.keys(body).sort().join(",") !== expectedKeys.sort().join(",") ||
    !idempotencyKey ||
    typeof expectedThreadVersion !== "number" ||
    !Number.isSafeInteger(expectedThreadVersion) ||
    expectedThreadVersion < 1 ||
    (action === "follow_up" &&
      (typeof followUpAt !== "string" || !isCanonicalInboxInstant(followUpAt)))
  )
    return {
      error: {
        statusCode: 400,
        code: "validation_failed",
        category: "validation",
        message: "Inbox triage command is invalid.",
      },
    };
  return {
    value: {
      idempotencyKey,
      expectedThreadVersion,
      followUpAt: action === "follow_up" ? (followUpAt as string) : null,
    },
  };
}

function parseInboxAssignment(request: FastifyRequest<{ Body: unknown }>):
  | {
      value: {
        idempotencyKey: string;
        expectedThreadVersion: number;
        assigneeMembershipId: string | null;
      };
    }
  | { error: PmsOperationsError } {
  const body = objectBody(request.body);
  const idempotencyKey = singleIdempotencyKey(request);
  const expectedThreadVersion = body?.expectedThreadVersion;
  const assigneeMembershipId = body?.assigneeMembershipId;
  if (
    !body ||
    Object.keys(body).sort().join(",") !==
      ["assigneeMembershipId", "expectedThreadVersion"].sort().join(",") ||
    !idempotencyKey ||
    typeof expectedThreadVersion !== "number" ||
    !Number.isSafeInteger(expectedThreadVersion) ||
    expectedThreadVersion < 1 ||
    (assigneeMembershipId !== null &&
      (typeof assigneeMembershipId !== "string" || !isUuid(assigneeMembershipId)))
  )
    return { error: invalidInboxStaffCommand("Inbox assignment command is invalid.") };
  return {
    value: {
      idempotencyKey,
      expectedThreadVersion,
      assigneeMembershipId: assigneeMembershipId as string | null,
    },
  };
}

function parseInboxInternalNote(
  request: FastifyRequest<{ Body: unknown }>,
):
  | { value: { idempotencyKey: string; expectedThreadVersion: number; text: string } }
  | { error: PmsOperationsError } {
  const body = objectBody(request.body);
  const idempotencyKey = singleIdempotencyKey(request);
  const expectedThreadVersion = body?.expectedThreadVersion;
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  if (
    !body ||
    Object.keys(body).sort().join(",") !== ["expectedThreadVersion", "text"].sort().join(",") ||
    !idempotencyKey ||
    typeof expectedThreadVersion !== "number" ||
    !Number.isSafeInteger(expectedThreadVersion) ||
    expectedThreadVersion < 1 ||
    !text ||
    text.length > 20_000
  )
    return { error: invalidInboxStaffCommand("Inbox internal note is invalid.") };
  return { value: { idempotencyKey, expectedThreadVersion, text } };
}

function parseInboxQuickReplyCreate(request: FastifyRequest<{ Body: unknown }>):
  | {
      value: {
        idempotencyKey: string;
        name: string;
        text: string;
        approvedVariables: string[];
      };
    }
  | { error: PmsOperationsError } {
  const body = objectBody(request.body);
  const idempotencyKey = singleIdempotencyKey(request);
  if (
    !body ||
    Object.keys(body).some((key) => !["name", "text", "approvedVariables"].includes(key)) ||
    !Object.hasOwn(body, "name") ||
    !Object.hasOwn(body, "text") ||
    !idempotencyKey
  )
    return { error: invalidInboxQuickReply("Inbox quick reply is invalid.") };
  const fields = normalizedInboxQuickReplyFields(body);
  return fields
    ? { value: { idempotencyKey, ...fields } }
    : { error: invalidInboxQuickReply("Inbox quick reply is invalid.") };
}

function parseInboxQuickReplyUpdate(request: FastifyRequest<{ Body: unknown }>):
  | {
      value: {
        idempotencyKey: string;
        expectedVersion: number;
        name: string;
        text: string;
        approvedVariables: string[];
      };
    }
  | { error: PmsOperationsError } {
  const body = objectBody(request.body);
  const idempotencyKey = singleIdempotencyKey(request);
  if (
    !body ||
    Object.keys(body).some(
      (key) => !["expectedVersion", "name", "text", "approvedVariables"].includes(key),
    ) ||
    !Object.hasOwn(body, "expectedVersion") ||
    !Object.hasOwn(body, "name") ||
    !Object.hasOwn(body, "text") ||
    !idempotencyKey ||
    !validInboxVersion(body.expectedVersion)
  )
    return { error: invalidInboxQuickReply("Inbox quick-reply update is invalid.") };
  const fields = normalizedInboxQuickReplyFields(body);
  return fields
    ? { value: { idempotencyKey, expectedVersion: body.expectedVersion as number, ...fields } }
    : { error: invalidInboxQuickReply("Inbox quick-reply update is invalid.") };
}

function parseInboxQuickReplyVersionedCommand(
  request: FastifyRequest<{ Body: unknown }>,
): { value: { idempotencyKey: string; expectedVersion: number } } | { error: PmsOperationsError } {
  const body = objectBody(request.body);
  const idempotencyKey = singleIdempotencyKey(request);
  if (
    !body ||
    Object.keys(body).length !== 1 ||
    !idempotencyKey ||
    !validInboxVersion(body.expectedVersion)
  )
    return { error: invalidInboxQuickReply("Inbox quick-reply archive is invalid.") };
  return { value: { idempotencyKey, expectedVersion: body.expectedVersion as number } };
}

function parseInboxQuickReplyPreview(
  request: FastifyRequest<{ Body: unknown }>,
): { value: { idempotencyKey: string; threadId: string } } | { error: PmsOperationsError } {
  const body = objectBody(request.body);
  const idempotencyKey = singleIdempotencyKey(request);
  if (
    !body ||
    Object.keys(body).length !== 1 ||
    !idempotencyKey ||
    typeof body.threadId !== "string" ||
    !isUuid(body.threadId)
  )
    return { error: invalidInboxQuickReply("Inbox quick-reply preview is invalid.") };
  return { value: { idempotencyKey, threadId: body.threadId } };
}

function parseInboxAssistance(request: FastifyRequest<{ Body: unknown }>):
  | { value: PmsInboxAssistanceRequest & { idempotencyKey: string } }
  | {
      error: PmsOperationsError;
    } {
  const body = objectBody(request.body);
  const idempotencyKey = singleIdempotencyKey(request);
  if (!body || !idempotencyKey || typeof body.kind !== "string")
    return { error: invalidInboxAssistance() };
  if (body.kind === "translate_message" || body.kind === "translate_draft") {
    const targetLanguage =
      typeof body.targetLanguage === "string" ? body.targetLanguage.trim() : "";
    if (
      Object.keys(body).sort().join(",") !== ["kind", "sourceText", "targetLanguage"].join(",") ||
      typeof body.sourceText !== "string" ||
      !body.sourceText.trim() ||
      body.sourceText.length > 20_000 ||
      !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/.test(targetLanguage)
    )
      return { error: invalidInboxAssistance() };
    return {
      value: { kind: body.kind, sourceText: body.sourceText, targetLanguage, idempotencyKey },
    };
  }
  if (body.kind === "summarize" || body.kind === "draft_reply") {
    if (
      Object.keys(body).sort().join(",") !== ["kind", "throughMessageId"].join(",") ||
      typeof body.throughMessageId !== "string" ||
      !isUuid(body.throughMessageId)
    )
      return { error: invalidInboxAssistance() };
    return { value: { kind: body.kind, throughMessageId: body.throughMessageId, idempotencyKey } };
  }
  return { error: invalidInboxAssistance() };
}

function parseInboxProviderAction(
  request: FastifyRequest<{ Body: unknown }>,
): { value: { idempotencyKey: string; expectedVersion: number } } | { error: PmsOperationsError } {
  const idempotencyKey = singleIdempotencyKey(request);
  const body = request.body === undefined ? {} : objectBody(request.body);
  if (
    !idempotencyKey ||
    !body ||
    Object.keys(body).some((key) => key !== "expectedVersion") ||
    !validInboxVersion(body.expectedVersion)
  )
    return {
      error: invalidInboxStaffCommand("Inbox provider-action request is invalid."),
    };
  return { value: { idempotencyKey, expectedVersion: body.expectedVersion as number } };
}

function normalizedInboxQuickReplyFields(
  body: Record<string, unknown>,
): { name: string; text: string; approvedVariables: string[] } | null {
  const name = typeof body.name === "string" ? boundedText(body.name, 200) : undefined;
  const text = typeof body.text === "string" ? boundedText(body.text, 20_000) : undefined;
  const approvedVariables = body.approvedVariables ?? [];
  if (
    !name ||
    !text ||
    !Array.isArray(approvedVariables) ||
    approvedVariables.length > 100 ||
    approvedVariables.some(
      (variable) => typeof variable !== "string" || !/^[a-z][a-z0-9_]{0,99}$/.test(variable),
    ) ||
    new Set(approvedVariables).size !== approvedVariables.length
  )
    return null;
  return { name, text, approvedVariables: [...approvedVariables] as string[] };
}

function validInboxVersion(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function invalidInboxQuickReply(message: string): PmsOperationsError {
  return { statusCode: 400, code: "validation_failed", category: "validation", message };
}

function invalidInboxAssistance(): PmsOperationsError {
  return {
    statusCode: 400,
    code: "validation_failed",
    category: "validation",
    message: "Inbox assistance request is invalid.",
  };
}

function invalidInboxStaffCommand(message: string): PmsOperationsError {
  return { statusCode: 400, code: "validation_failed", category: "validation", message };
}

function parseInboxReply(request: FastifyRequest<{ Body: unknown }>):
  | {
      value: {
        idempotencyKey: string;
        expectedThreadVersion: number;
        text: string | null;
        attachmentMediaIds: string[];
      };
    }
  | { error: PmsOperationsError } {
  const body = objectBody(request.body);
  const idempotencyKey = singleIdempotencyKey(request);
  if (
    !body ||
    Object.keys(body).some(
      (key) => !["expectedThreadVersion", "text", "attachmentMediaIds"].includes(key),
    ) ||
    !idempotencyKey ||
    typeof body.expectedThreadVersion !== "number" ||
    !Number.isSafeInteger(body.expectedThreadVersion) ||
    Number(body.expectedThreadVersion) < 1 ||
    (body.text !== undefined && typeof body.text !== "string") ||
    (body.attachmentMediaIds !== undefined && !Array.isArray(body.attachmentMediaIds))
  )
    return { error: invalidInboxReply() };
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (text.length > 20_000) return { error: invalidInboxReply() };
  const attachmentMediaIds = (body.attachmentMediaIds ?? []).map((value) =>
    typeof value === "string" ? value.trim() : "",
  );
  if (
    attachmentMediaIds.length > 10 ||
    attachmentMediaIds.some((id) => !isUuid(id)) ||
    new Set(attachmentMediaIds).size !== attachmentMediaIds.length ||
    (!text && attachmentMediaIds.length === 0)
  )
    return { error: invalidInboxReply() };
  return {
    value: {
      idempotencyKey,
      expectedThreadVersion: Number(body.expectedThreadVersion),
      text: text || null,
      attachmentMediaIds,
    },
  };
}

const REPLY_DRAFT_THREAD_NOT_FOUND: PmsInboxReplyDraftError = {
  code: "thread_not_found",
  message: "PMS Inbox conversation was not found.",
};

function inboxDraftWrite(context: RequestContext, idempotencyKey: string | null) {
  return {
    idempotencyKey,
    actorUserId: context.actor.internalUserId,
    requestId: context.audit.requestId,
    correlationId: context.audit.correlationId ?? null,
    source: context.audit.source,
  };
}

/** The draft's body, and the Idempotency-Key header when one was sent (once, 1-200 characters). */
function parseDraftCommand(
  request: FastifyRequest,
  keys: readonly string[],
):
  | { body: Record<string, unknown>; idempotencyKey: string | null }
  | { error: PmsOperationsError } {
  const body = request.body;
  const invalid = {
    error: {
      statusCode: 400,
      code: "invalid_body",
      category: "validation",
      message: `Send only ${keys.join(" and ")}, and at most one Idempotency-Key header.`,
    } satisfies PmsOperationsError,
  };
  if (!body || typeof body !== "object" || Array.isArray(body)) return invalid;
  const record = body as Record<string, unknown>;
  if (Object.keys(record).some((key) => !keys.includes(key))) return invalid;
  const sent = request.headers["idempotency-key"] !== undefined;
  const idempotencyKey = singleIdempotencyKey(request) ?? null;
  if (sent && !idempotencyKey) return invalid;
  return { body: record, idempotencyKey };
}

function parseReplyDraftSave(request: FastifyRequest):
  | {
      value: { text: string; expectedThreadVersion: number };
      idempotencyKey: string | null;
    }
  | { error: PmsOperationsError } {
  const parsed = parseDraftCommand(request, ["text", "expectedThreadVersion"]);
  if ("error" in parsed) return parsed;
  const { text, expectedThreadVersion } = parsed.body;
  const trimmed = typeof text === "string" ? text.trim() : "";
  if (
    trimmed.length < 1 ||
    trimmed.length > 20_000 ||
    typeof expectedThreadVersion !== "number" ||
    !Number.isSafeInteger(expectedThreadVersion) ||
    expectedThreadVersion < 1
  )
    return {
      error: {
        statusCode: 400,
        code: "validation_failed",
        category: "validation",
        message: "A reply draft needs its text (1 to 20000 characters) and the thread version.",
      },
    };
  return {
    value: { text: trimmed, expectedThreadVersion },
    idempotencyKey: parsed.idempotencyKey,
  };
}

function parseReplyDraftDiscard(
  request: FastifyRequest,
): { value: { draftId: string }; idempotencyKey: string | null } | { error: PmsOperationsError } {
  const parsed = parseDraftCommand(request, ["draftId"]);
  if ("error" in parsed) return parsed;
  const { draftId } = parsed.body;
  if (typeof draftId !== "string" || !isUuid(draftId))
    return {
      error: {
        statusCode: 400,
        code: "validation_failed",
        category: "validation",
        message: "Send the draftId of the draft to discard.",
      },
    };
  return { value: { draftId: draftId.toLowerCase() }, idempotencyKey: parsed.idempotencyKey };
}

function sendReplyDraftError(reply: FastifyReply, error: PmsInboxReplyDraftError): FastifyReply {
  const statusCode =
    error.code === "thread_not_found" || error.code === "reply_draft_not_found" ? 404 : 409;
  return sendPmsOperationsError(reply, {
    statusCode,
    code: error.code,
    category: statusCode === 404 ? "not_found" : "conflict",
    message: error.message,
    ...(error.currentVersion === undefined
      ? {}
      : { details: { currentVersion: error.currentVersion } }),
  });
}

function sendIdempotencyConflict(reply: FastifyReply): FastifyReply {
  return sendPmsOperationsError(reply, {
    statusCode: 409,
    code: "idempotency_conflict",
    category: "conflict",
    message: "This Idempotency-Key was used for another request.",
  });
}

function singleIdempotencyKey(request: FastifyRequest): string | undefined {
  const occurrences = request.raw.rawHeaders.filter(
    (value, index) => index % 2 === 0 && value.toLowerCase() === "idempotency-key",
  ).length;
  return occurrences === 1 && typeof request.headers["idempotency-key"] === "string"
    ? boundedText(request.headers["idempotency-key"], 200)
    : undefined;
}

function invalidInboxReply(): PmsOperationsError {
  return {
    statusCode: 400,
    code: "validation_failed",
    category: "validation",
    message: "Reply requires a thread version and text or valid attachment media IDs.",
  };
}

function boundedText(value: string, max: number): string | undefined {
  const normalized = value.trim();
  return normalized.length >= 1 && normalized.length <= max ? normalized : undefined;
}

function redactInboxGuestContact(
  thread: PmsInboxThreadSummary,
  canReadGuestContact: boolean,
): PmsInboxThreadSummary {
  return canReadGuestContact
    ? thread
    : {
        ...thread,
        guest: { displayName: thread.guest.displayName },
        // The guest's Instagram username is a contact handle too.
        concierge: thread.concierge && { ...thread.concierge, guestUsername: null },
      };
}

function hasUnsafeInboxAttachment(item: PmsInboxTimelineItem): boolean {
  if (item.kind === "internal_note") return false;
  return item.message.attachments.some((attachment) =>
    attachment.availability === "unavailable"
      ? attachment.accessPath !== null
      : !attachment.mediaId.trim() ||
        !attachment.filename.trim() ||
        !attachment.contentType.trim() ||
        !Number.isSafeInteger(attachment.size) ||
        attachment.size < 0 ||
        !isAuthenticatedInboxMediaPath(attachment.accessPath),
  );
}

function isAuthenticatedInboxMediaPath(path: string): boolean {
  try {
    const url = new URL(path, "https://inbox.invalid");
    return (
      url.origin === "https://inbox.invalid" &&
      !url.search &&
      !url.hash &&
      url.pathname === path &&
      path.startsWith("/api/media/")
    );
  } catch {
    return false;
  }
}

function sendInboxReadError(reply: FastifyReply, error: PmsInboxReadError): FastifyReply {
  return sendPmsOperationsError(reply, {
    statusCode: error.code === "thread_not_found" ? 404 : 400,
    code: error.code,
    category: error.code === "thread_not_found" ? "not_found" : "validation",
    message: error.message,
  });
}

function sendInboxStartDirectEmailError(
  reply: FastifyReply,
  error: PmsInboxStartDirectEmailError,
): FastifyReply {
  const statusCode = error.code === "idempotency_conflict" ? 409 : 400;
  return sendPmsOperationsError(reply, {
    statusCode,
    code: error.code,
    category: statusCode === 409 ? "conflict" : "validation",
    message: error.message,
  });
}

function sendInboxMarkReadError(
  reply: FastifyReply,
  error: Extract<Awaited<ReturnType<PmsInboxMarkReadPort["markRead"]>>, { ok: false }>["error"],
): FastifyReply {
  const statusCode =
    error.code === "thread_not_found" ? 404 : error.code === "idempotency_conflict" ? 409 : 400;
  return sendPmsOperationsError(reply, {
    statusCode,
    code: error.code,
    category: statusCode === 404 ? "not_found" : statusCode === 409 ? "conflict" : "validation",
    message: error.message,
  });
}

function sendInboxTriageError(
  reply: FastifyReply,
  error: Extract<Awaited<ReturnType<PmsInboxTriagePort["transition"]>>, { ok: false }>["error"],
): FastifyReply {
  const statusCode =
    error.code === "thread_not_found"
      ? 404
      : error.code === "thread_version_conflict" || error.code === "idempotency_conflict"
        ? 409
        : 400;
  return sendPmsOperationsError(reply, {
    statusCode,
    code: error.code,
    category: statusCode === 404 ? "not_found" : statusCode === 409 ? "conflict" : "validation",
    message: error.message,
    ...(error.currentVersion === undefined
      ? {}
      : { details: { currentVersion: error.currentVersion } }),
  });
}

function sendInboxStaffCommandError(
  reply: FastifyReply,
  error: Extract<Awaited<ReturnType<PmsInboxStaffCommandPort["assign"]>>, { ok: false }>["error"],
): FastifyReply {
  const statusCode =
    error.code === "thread_not_found"
      ? 404
      : error.code === "thread_version_conflict" || error.code === "idempotency_conflict"
        ? 409
        : 400;
  return sendPmsOperationsError(reply, {
    statusCode,
    code: error.code,
    category: statusCode === 404 ? "not_found" : statusCode === 409 ? "conflict" : "validation",
    message: error.message,
    ...(error.currentVersion === undefined
      ? {}
      : { details: { currentVersion: error.currentVersion } }),
  });
}

function sendInboxQuickReplyError(
  reply: FastifyReply,
  error: PmsInboxQuickReplyError,
): FastifyReply {
  const statusCode =
    error.code === "quick_reply_not_found" || error.code === "thread_not_found"
      ? 404
      : error.code === "quick_reply_version_conflict" ||
          error.code === "quick_reply_name_conflict" ||
          error.code === "idempotency_conflict"
        ? 409
        : 400;
  return sendPmsOperationsError(reply, {
    statusCode,
    code: error.code,
    category: statusCode === 404 ? "not_found" : statusCode === 409 ? "conflict" : "validation",
    message: error.message,
    ...(error.currentVersion === undefined
      ? {}
      : { details: { currentVersion: error.currentVersion } }),
  });
}

function sendInboxAssistanceError(
  reply: FastifyReply,
  error: PmsInboxAssistanceError,
): FastifyReply {
  const statusCode =
    error.code === "thread_not_found"
      ? 404
      : error.code === "idempotency_conflict"
        ? 409
        : error.code === "assistance_unavailable"
          ? 503
          : 400;
  return sendPmsOperationsError(reply, {
    statusCode,
    code: error.code,
    category:
      statusCode === 404
        ? "not_found"
        : statusCode === 409
          ? "conflict"
          : statusCode === 503
            ? "side_effect"
            : "validation",
    message: error.message,
  });
}

function sendInboxProviderActionError(
  reply: FastifyReply,
  error: PmsInboxProviderActionError,
): FastifyReply {
  const statusCode =
    error.code === "thread_not_found"
      ? 404
      : error.code === "thread_version_conflict" ||
          error.code === "provider_action_unavailable" ||
          error.code === "idempotency_conflict"
        ? 409
        : 400;
  return sendPmsOperationsError(reply, {
    statusCode,
    code: error.code,
    category: statusCode === 404 ? "not_found" : statusCode === 409 ? "conflict" : "validation",
    message: error.message,
  });
}

function sendInboxReplyError(
  reply: FastifyReply,
  error: Extract<Awaited<ReturnType<PmsInboxReplyPort["reply"]>>, { ok: false }>["error"],
): FastifyReply {
  const statusCode =
    error.code === "thread_not_found"
      ? 404
      : error.code === "thread_version_conflict" ||
          error.code === "idempotency_conflict" ||
          error.code === "ai_draft_waiting" ||
          error.code === "reply_not_possible"
        ? 409
        : error.code === "attachment_too_large"
          ? 413
          : error.code === "unsupported_attachment_type"
            ? 415
            : error.code === "delegation_refused"
              ? 403
              : isGuestSendTextRefusal(error.code)
                ? 422
                : 400;
  return sendPmsOperationsError(reply, {
    statusCode,
    code: error.code,
    category:
      statusCode === 404
        ? "not_found"
        : statusCode === 409
          ? "conflict"
          : statusCode === 403
            ? "authorization"
            : "validation",
    message: error.message,
    ...(error.currentVersion === undefined
      ? {}
      : { details: { currentVersion: error.currentVersion } }),
  });
}

function validAcceptedInboxReply(
  delivery: NonNullable<PmsInboxMessage["delivery"]>,
  acceptedAt: string,
): boolean {
  const instant = Date.parse(acceptedAt);
  const validInstant = Number.isFinite(instant) && new Date(instant).toISOString() === acceptedAt;
  if (!validInstant || delivery.providerAcknowledgedAt !== null) return false;
  return delivery.state === "queued"
    ? (delivery.channel === "ota" || delivery.channel === "email") && delivery.reasonCode === null
    : delivery.state === "held" &&
        delivery.channel === null &&
        Boolean(delivery.reasonCode?.trim());
}

function validInboxTriageResult(
  value: Extract<Awaited<ReturnType<PmsInboxTriagePort["transition"]>>, { ok: true }>["value"],
  propertyId: string,
  threadId: string,
  action: PmsInboxTriageAction,
  input: { expectedThreadVersion: number; followUpAt: string | null },
): boolean {
  const expectedState =
    action === "done" ? "done" : action === "follow_up" ? "follow_up" : "needs_attention";
  return (
    value.propertyId === propertyId &&
    value.threadId === threadId &&
    value.attentionState === expectedState &&
    value.followUpAt === (action === "follow_up" ? input.followUpAt : null) &&
    Number.isSafeInteger(value.threadVersion) &&
    value.threadVersion > input.expectedThreadVersion
  );
}

function validInboxAssignmentResult(
  value: Extract<Awaited<ReturnType<PmsInboxStaffCommandPort["assign"]>>, { ok: true }>["value"],
  propertyId: string,
  threadId: string,
  input: { expectedThreadVersion: number; assigneeMembershipId: string | null },
): boolean {
  const validAssignee =
    input.assigneeMembershipId === null
      ? value.assignedTo === null
      : value.assignedTo?.membershipId === input.assigneeMembershipId &&
        Boolean(value.assignedTo.displayName.trim());
  return (
    value.propertyId === propertyId &&
    value.threadId === threadId &&
    validAssignee &&
    value.threadVersion === input.expectedThreadVersion + 1
  );
}

function validInboxInternalNoteResult(
  value: Extract<Awaited<ReturnType<PmsInboxStaffCommandPort["addNote"]>>, { ok: true }>["value"],
  propertyId: string,
  threadId: string,
  actorMembershipId: string,
  input: { expectedThreadVersion: number; text: string },
): boolean {
  return (
    value.propertyId === propertyId &&
    value.threadId === threadId &&
    isUuid(value.note.id) &&
    value.note.author.membershipId === actorMembershipId &&
    Boolean(value.note.author.displayName.trim()) &&
    value.note.text === input.text &&
    isCanonicalInboxInstant(value.note.occurredAt) &&
    value.threadVersion === input.expectedThreadVersion + 1
  );
}

function publicInboxQuickReply(quickReply: PmsInboxQuickReply) {
  return {
    id: quickReply.id,
    name: quickReply.name,
    text: quickReply.text,
    approvedVariables: quickReply.approvedVariables,
    version: quickReply.version,
    createdAt: quickReply.createdAt,
    updatedAt: quickReply.updatedAt,
  };
}

function validInboxQuickReply(quickReply: PmsInboxQuickReply, propertyId: string): boolean {
  return (
    quickReply.propertyId === propertyId &&
    isUuid(quickReply.id) &&
    Boolean(boundedText(quickReply.name, 200)) &&
    Boolean(boundedText(quickReply.text, 20_000)) &&
    Array.isArray(quickReply.approvedVariables) &&
    quickReply.approvedVariables.length <= 100 &&
    quickReply.approvedVariables.every((variable) => /^[a-z][a-z0-9_]{0,99}$/.test(variable)) &&
    new Set(quickReply.approvedVariables).size === quickReply.approvedVariables.length &&
    validInboxVersion(quickReply.version) &&
    isCanonicalInboxInstant(quickReply.createdAt) &&
    isCanonicalInboxInstant(quickReply.updatedAt)
  );
}

function validInboxQuickReplyPreview(
  value: Extract<Awaited<ReturnType<PmsInboxQuickReplyPort["preview"]>>, { ok: true }>["value"],
  propertyId: string,
  quickReplyId: string,
  threadId: string,
): boolean {
  return (
    value.propertyId === propertyId &&
    value.quickReplyId === quickReplyId &&
    value.threadId === threadId &&
    typeof value.renderedText === "string" &&
    value.renderedText.length <= 20_000 &&
    Array.isArray(value.unresolvedVariables) &&
    value.unresolvedVariables.every(
      (variable) =>
        typeof variable === "string" &&
        Boolean(variable.trim()) &&
        variable.length <= 100 &&
        !variable.includes("{") &&
        !variable.includes("}"),
    ) &&
    new Set(value.unresolvedVariables).size === value.unresolvedVariables.length &&
    value.composerUseAllowed === (value.unresolvedVariables.length === 0)
  );
}

function validInboxAssistance(
  value: Extract<Awaited<ReturnType<PmsInboxAssistancePort["assist"]>>, { ok: true }>["value"],
  propertyId: string,
  threadId: string,
  input: PmsInboxAssistanceRequest,
): boolean {
  const basedThroughMessageId =
    input.kind === "summarize" || input.kind === "draft_reply" ? input.throughMessageId : null;
  return (
    value.propertyId === propertyId &&
    value.threadId === threadId &&
    value.kind === input.kind &&
    typeof value.assistedText === "string" &&
    Boolean(value.assistedText.trim()) &&
    value.assistedText.length <= 20_000 &&
    value.attribution === "ai_assisted" &&
    value.reviewRequired === true &&
    value.basedThroughMessageId === basedThroughMessageId
  );
}

function validInboxProviderAction(
  value: Extract<
    Awaited<ReturnType<PmsInboxProviderActionPort["noReplyNeeded"]>>,
    { ok: true }
  >["value"],
  propertyId: string,
  threadId: string,
): boolean {
  return (
    value.propertyId === propertyId &&
    value.threadId === threadId &&
    ["booking_com_no_reply_needed", "channex_close", "airbnb_preapprove"].includes(value.action) &&
    isUuid(value.jobId) &&
    isCanonicalInboxInstant(value.acceptedAt) &&
    value.attentionStateChanged === false
  );
}

function validInboxStartDirectEmail(
  value: Awaited<ReturnType<PmsInboxStartDirectEmailPort["start"]>> extends infer Result
    ? Result extends { ok: true; value: infer Value }
      ? Value
      : never
    : never,
  propertyId: string,
  bookingId: string,
): boolean {
  return (
    value.propertyId === propertyId &&
    value.bookingId === bookingId &&
    typeof value.created === "boolean" &&
    isUuid(value.thread.id) &&
    value.thread.source === "manual" &&
    value.thread.sourceThreadId === `direct-email:${bookingId}:v1` &&
    ["needs_attention", "follow_up", "done"].includes(value.thread.attentionState) &&
    value.thread.channel === "email" &&
    Number.isSafeInteger(value.thread.version) &&
    value.thread.version >= 1 &&
    isCanonicalInboxInstant(value.thread.activityAt) &&
    validInboxReplyRoute(value.thread.replyRoute)
  );
}

function validInboxReplyRoute(route: PmsInboxEmailReplyRoute): boolean {
  return route.state === "ready"
    ? route.channel === "email" && route.providerChannel === null && route.reasonCode === null
    : route.channel === null &&
        route.providerChannel === null &&
        [
          "guest_email_unavailable",
          "approved_sender_unavailable",
          "email_policy_disallowed",
        ].includes(route.reasonCode);
}

function inboxBookingConversationThread(
  thread: PmsInboxBookingConversationThread | null,
): PmsInboxBookingConversationThread | null {
  if (!thread) return null;
  if (
    !isUuid(thread.id) ||
    !["needs_attention", "follow_up", "done"].includes(thread.attentionState) ||
    !Number.isSafeInteger(thread.unreadCount) ||
    thread.unreadCount < 0
  )
    throw new Error("Inbox booking conversation thread is invalid");
  return { id: thread.id, attentionState: thread.attentionState, unreadCount: thread.unreadCount };
}

function inboxStaffCommandAuthorization(options: PmsOperationsRoutesOptions) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (!writePmsOperationsCorsHeaders(request, reply, options.allowedOrigins ?? [])) {
      sendPmsOperationsError(reply, missingOriginPermission());
      return;
    }
    const context = await enforcePmsPropertyAccessPolicy(
      request,
      reply,
      (request.params as PmsPropertyParams).propertyId,
      "pms.inbox.reply",
      options.propertyAccessRepository,
    );
    if (context && !hasPermission(context, "pms.inbox.read"))
      sendPmsOperationsError(reply, {
        statusCode: 403,
        code: "missing_permission",
        category: "authorization",
        message: "Missing required PMS Inbox read permission.",
      });
  };
}

function inboxCommandActor(context: RequestContext): {
  organizationId: string;
  actorUserId: string;
  actorMembershipId: string;
  audit: { requestId: string; correlationId: string; requestedAt: string };
} {
  return {
    organizationId: context.selectedOrganization.organizationId,
    actorUserId: context.actor.internalUserId,
    actorMembershipId: context.membership.membershipId,
    audit: inboxCommandAudit(context),
  };
}

function inboxCommandAudit(context: RequestContext): {
  requestId: string;
  correlationId: string;
  requestedAt: string;
} {
  return {
    requestId: context.audit.requestId,
    correlationId: context.audit.correlationId ?? context.audit.requestId,
    requestedAt: context.audit.receivedAt,
  };
}

function isCanonicalInboxInstant(value: string): boolean {
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
}

function invalidQuery(message: string): PmsOperationsError {
  return { statusCode: 400, code: "invalid_query", category: "validation", message };
}

function toCalendarRange(
  query: PmsCalendarQuery,
): { value: { from: string; to: string } } | { error: PmsOperationsError } {
  if (!query.from || !query.to) {
    return {
      error: {
        statusCode: 400,
        code: "invalid_query",
        category: "validation",
        message: "Calendar requires from and to date query parameters.",
      },
    };
  }

  const range = toRequiredDateRange(query.from, query.to);
  if ("error" in range) return range;

  const days = daysInclusive(range.value.from, range.value.to);
  if (days > PMS_CALENDAR_MAX_RANGE_DAYS) {
    return {
      error: {
        statusCode: 400,
        code: "invalid_date_range",
        category: "validation",
        message: "Calendar date range cannot exceed 370 days.",
      },
    };
  }

  return range;
}

function toOptionalDateRange(
  query: PmsRoomBlocksQuery,
): { value: { from?: string; to?: string } | undefined } | { error: PmsOperationsError } {
  const from = query.from?.trim() || undefined;
  const to = query.to?.trim() || undefined;
  if (!from && !to) return { value: undefined };

  if (from && !isDateOnly(from)) {
    return { error: invalidDateRangeError() };
  }
  if (to && !isDateOnly(to)) {
    return { error: invalidDateRangeError() };
  }
  if (from && to && daysInclusive(from, to) < 1) {
    return { error: invalidDateRangeError() };
  }

  return { value: { from, to } };
}

function toRequiredDateRange(
  rawFrom: string,
  rawTo: string,
): { value: { from: string; to: string } } | { error: PmsOperationsError } {
  const from = rawFrom.trim();
  const to = rawTo.trim();
  if (!isDateOnly(from) || !isDateOnly(to) || daysInclusive(from, to) < 1) {
    return { error: invalidDateRangeError() };
  }

  return { value: { from, to } };
}

function invalidDateRangeError(): PmsOperationsError {
  return {
    statusCode: 400,
    code: "invalid_date_range",
    category: "validation",
    message: "Invalid PMS operations date range.",
  };
}

function toReservationFilters(
  query: PmsReservationListQuery,
  canReadGuestContact: boolean,
): { value: PmsReservationListFilters } | { error: PmsOperationsError } {
  const arrivalFrom = query.arrivalFrom?.trim() || undefined;
  const arrivalTo = query.arrivalTo?.trim() || undefined;

  if (arrivalFrom && !isDateOnly(arrivalFrom)) {
    return { error: invalidReservationQueryError() };
  }
  if (arrivalTo && !isDateOnly(arrivalTo)) {
    return { error: invalidReservationQueryError() };
  }
  if (arrivalFrom && arrivalTo && daysInclusive(arrivalFrom, arrivalTo) < 1) {
    return { error: invalidReservationQueryError() };
  }

  return {
    value: {
      status: query.status?.trim() || undefined,
      arrivalFrom,
      arrivalTo,
      search: query.search?.trim() || undefined,
      canReadGuestContact,
      limit: clampInteger(
        query.limit,
        PMS_RESERVATION_LIST_DEFAULT_LIMIT,
        PMS_RESERVATION_LIST_MIN_LIMIT,
        PMS_RESERVATION_LIST_MAX_LIMIT,
      ),
      offset: clampInteger(
        query.offset,
        PMS_RESERVATION_LIST_DEFAULT_OFFSET,
        PMS_RESERVATION_LIST_DEFAULT_OFFSET,
        Number.MAX_SAFE_INTEGER,
      ),
    },
  };
}

function toReservationStayRange(
  query: PmsReservationListQuery,
): { value?: { from: string; to: string } } | { error: PmsOperationsError } {
  const from = query.stayFrom?.trim() || undefined;
  const to = query.stayTo?.trim() || undefined;
  if (!from && !to) return {};
  if (!from || !to) return { error: invalidReservationQueryError() };
  if (!isDateOnly(from) || !isDateOnly(to)) return { error: invalidReservationQueryError() };
  if (daysInclusive(from, to) < 1) return { error: invalidReservationQueryError() };
  return { value: { from, to } };
}

function hasReservationListFilters(filters: PmsReservationListFilters): boolean {
  return Boolean(filters.status || filters.arrivalFrom || filters.arrivalTo || filters.search);
}

function invalidReservationQueryError(): PmsOperationsError {
  return {
    statusCode: 400,
    code: "invalid_query",
    category: "validation",
    message: "Invalid PMS reservations query.",
  };
}

function toAssignmentCommand(
  propertyId: string,
  guestBookingId: string,
  body: unknown,
): { value: PmsAssignmentCommand } | { error: PmsOperationsError } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { error: invalidAssignmentBodyError("Assignment command body must be an object.") };
  }

  const raw = body as Record<string, unknown>;
  const commandId = stringField(raw.commandId);
  const idempotencyKey = stringField(raw.idempotencyKey);
  const expectedVersion = optionalStringField(raw.expectedVersion);
  const explicitAction = optionalStringField(raw.action);
  const inferredAction = inferAssignmentAction(raw, explicitAction);

  if (!commandId || !idempotencyKey || !inferredAction) {
    return {
      error: invalidAssignmentBodyError(
        "Assignment command requires commandId, idempotencyKey, and a valid action.",
      ),
    };
  }

  const assignmentId = optionalStringField(raw.assignmentId);
  const targetAssignmentId = optionalStringField(raw.targetAssignmentId);
  const position = optionalPositiveInteger(raw.position);
  const targetPosition = optionalPositiveInteger(raw.targetPosition);
  const roomId = nullableStringField(raw.roomId);
  const hasRatePolicy = Object.hasOwn(raw, "ratePolicy");
  const ratePolicy = raw.ratePolicy;
  const hasTargetRatePlan = Object.hasOwn(raw, "targetRatePlanId");
  const targetRatePlanId = raw.targetRatePlanId;

  for (const [field, value] of [
    ["assignmentId", assignmentId],
    ["targetAssignmentId", targetAssignmentId],
    ["roomId", roomId],
  ] as const) {
    if (value !== undefined && value !== null && !isUuid(value)) {
      return { error: invalidAssignmentBodyError(`${field} must be a UUID.`) };
    }
  }

  if ((inferredAction === "assign" || inferredAction === "move") && !roomId) {
    return { error: invalidAssignmentBodyError("Assign and move commands require roomId.") };
  }
  if (
    hasRatePolicy &&
    (inferredAction !== "move" ||
      typeof ratePolicy !== "string" ||
      !["preserve", "target_base"].includes(ratePolicy))
  ) {
    return { error: invalidAssignmentBodyError("ratePolicy is invalid for this command.") };
  }
  if (
    hasTargetRatePlan &&
    (ratePolicy !== "target_base" ||
      typeof targetRatePlanId !== "string" ||
      !targetRatePlanId ||
      targetRatePlanId.length > 200 ||
      targetRatePlanId !== targetRatePlanId.trim())
  ) {
    return {
      error: invalidAssignmentBodyError("targetRatePlanId is only valid with a target_base move."),
    };
  }
  if (inferredAction === "unassign" && roomId !== null) {
    return { error: invalidAssignmentBodyError("Unassign commands must not include roomId.") };
  }
  if (inferredAction === "swap" && !targetAssignmentId && !targetPosition) {
    return {
      error: invalidAssignmentBodyError(
        "Swap commands require targetAssignmentId or targetPosition.",
      ),
    };
  }

  return {
    value: {
      propertyId,
      guestBookingId,
      commandId,
      idempotencyKey,
      expectedVersion,
      action: inferredAction,
      assignmentId,
      position,
      roomId,
      targetAssignmentId,
      targetPosition,
      ...(inferredAction === "move" && ratePolicy === "target_base" ? { ratePolicy } : {}),
      ...(hasTargetRatePlan ? { targetRatePlanId: targetRatePlanId as string } : {}),
    },
  };
}

function toOperationalStatusCommand(
  propertyId: string,
  guestBookingId: string,
  request: FastifyRequest<{ Body: unknown }>,
): { value: PmsOperationalStatusCommand } | { error: PmsOperationsError } {
  const metadata = toOperationalCommandMetadata(request.body, "Operational status command");
  if ("error" in metadata) return metadata;
  const raw = request.body as Record<string, unknown>;
  const status = optionalStringField(raw.status);
  if (!isOperationalStatus(status)) {
    return { error: invalidBody("Operational status command requires a valid status.") };
  }

  return {
    value: {
      propertyId,
      guestBookingId,
      ...metadata.value,
      status,
      audit: pmsOperationsCommandAudit(request, metadata.value.commandId, "Update PMS status"),
    },
  };
}

function toBookingLifecycleCommand(
  propertyId: string,
  guestBookingId: string,
  request: FastifyRequest<{ Body: unknown }>,
  action: string,
): { value: PmsBookingLifecycleCommand } | { error: PmsOperationsError } {
  const metadata = toOperationalCommandMetadata(request.body, `${action} command`);
  if ("error" in metadata) return metadata;
  return {
    value: {
      propertyId,
      guestBookingId,
      commandId: metadata.value.commandId,
      idempotencyKey: metadata.value.idempotencyKey,
      audit: pmsOperationsCommandAudit(request, metadata.value.commandId, action),
    },
  };
}

/**
 * Mark paid (VAY-2532 B2): the balance and currency the payment was read with, both or neither, as
 * the reservation shows them. An AI change always names them, so its payment is recorded only for
 * the amount the person said Yes to.
 */
function toExpectedBalance(
  body: Record<string, unknown>,
  aiChange: boolean,
):
  | { value: Pick<PmsBookingLifecycleCommand, "expectedBalanceAmount" | "expectedCurrency"> }
  | { error: PmsOperationsError } {
  const amount = body.expectedBalanceAmount;
  const currency = body.expectedCurrency;
  if (amount === undefined && currency === undefined && !aiChange) return { value: {} };
  if (
    typeof amount !== "string" ||
    !/^\d{1,13}(?:\.\d{1,2})?$/.test(amount) ||
    typeof currency !== "string" ||
    !/^[A-Z]{3}$/.test(currency)
  ) {
    return {
      error: invalidBody(
        "expectedBalanceAmount (a decimal amount) and expectedCurrency (a 3-letter code) go " +
          "together, and an AI change needs both.",
      ),
    };
  }
  return { value: { expectedBalanceAmount: amount, expectedCurrency: currency } };
}

/**
 * Accept (VAY-2532 D1): what accepting charges as the reservation was read (a held card's amount,
 * else the total) and its currency, both or neither. An AI change always names them, so a request
 * is accepted only for the amount the person said Yes to.
 */
function toExpectedAcceptAmount(
  body: Record<string, unknown>,
  aiChange: boolean,
):
  | { value: Pick<PmsBookingLifecycleCommand, "expectedAmount" | "expectedCurrency"> }
  | { error: PmsOperationsError } {
  const amount = body.expectedAmount;
  const currency = body.expectedCurrency;
  if (amount === undefined && currency === undefined && !aiChange) return { value: {} };
  if (
    typeof amount !== "string" ||
    !/^\d{1,13}(?:\.\d{1,2})?$/.test(amount) ||
    typeof currency !== "string" ||
    !/^[A-Z]{3}$/.test(currency)
  ) {
    return {
      error: invalidBody(
        "expectedAmount (a decimal amount) and expectedCurrency (a 3-letter code) go together, " +
          "and an AI change needs both.",
      ),
    };
  }
  return { value: { expectedAmount: amount, expectedCurrency: currency } };
}

function toCheckInCommand(
  propertyId: string,
  guestBookingId: string,
  request: FastifyRequest<{ Body: unknown }>,
): { value: PmsCheckInCommand } | { error: PmsOperationsError } {
  const metadata = toOperationalCommandMetadata(request.body, "Check-in command");
  if ("error" in metadata) return metadata;
  const raw = request.body as Record<string, unknown>;
  const assignmentId = optionalStringField(raw.assignmentId);
  if (assignmentId && !isUuid(assignmentId)) {
    return { error: invalidBody("assignmentId must be a UUID.") };
  }

  return {
    value: {
      propertyId,
      guestBookingId,
      ...metadata.value,
      assignmentId,
      stepResults: Array.isArray(raw.stepResults) ? raw.stepResults : [],
      pendingFlags: toStringArray(raw.pendingFlags),
      audit: pmsOperationsCommandAudit(request, metadata.value.commandId, "Check in guest"),
    },
  };
}

function toCheckInReverseCommand(
  propertyId: string,
  guestBookingId: string,
  request: FastifyRequest<{ Body: unknown }>,
): { value: PmsCheckInReverseCommand } | { error: PmsOperationsError } {
  const metadata = toOperationalCommandMetadata(request.body, "Check-in reversal");
  if ("error" in metadata) return metadata;
  const { commandId, idempotencyKey, expectedVersion } = metadata.value;
  // Only the stay as the check-in left it: a reversal without a version would undo later changes.
  if (!expectedVersion) {
    return { error: invalidBody("Check-in reversal requires expectedVersion.") };
  }
  const raw = request.body as Record<string, unknown>;
  const assignmentId = optionalStringField(raw.assignmentId);
  if (raw.assignmentId !== undefined && (!assignmentId || !isUuid(assignmentId))) {
    return { error: invalidBody("assignmentId must be a UUID.") };
  }
  return {
    value: {
      propertyId,
      guestBookingId,
      commandId,
      idempotencyKey,
      expectedVersion,
      ...(assignmentId ? { assignmentId } : {}),
      reverse: "check_in",
      audit: pmsOperationsCommandAudit(request, commandId, "Reverse check-in"),
    },
  };
}

function toCheckOutCommand(
  propertyId: string,
  guestBookingId: string,
  request: FastifyRequest<{ Body: PmsCheckOutCommandBody }>,
): { value: PmsCheckOutCommand } | { error: PmsOperationsError } {
  const metadata = toOperationalCommandMetadata(request.body, "Check-out command");
  if ("error" in metadata) return metadata;
  const raw = request.body as Record<string, unknown>;
  const assignmentId = optionalStringField(raw.assignmentId);
  const checkoutNotes = optionalStringField(raw.checkoutNotes);

  if (assignmentId && !isUuid(assignmentId)) {
    return { error: invalidBody("assignmentId must be a UUID.") };
  }
  if (!Array.isArray(raw.inspectionResults)) {
    return { error: invalidBody("Check-out command requires inspectionResults as an array.") };
  }
  if (!Array.isArray(raw.chargesSettled)) {
    return { error: invalidBody("Check-out command requires chargesSettled as an array.") };
  }
  const fulfilledAddonSelectionIds =
    raw.fulfilledAddonSelectionIds === undefined ? [] : raw.fulfilledAddonSelectionIds;
  if (
    !Array.isArray(fulfilledAddonSelectionIds) ||
    !fulfilledAddonSelectionIds.every(
      (selectionId): selectionId is string =>
        typeof selectionId === "string" && isUuid(selectionId.trim()),
    ) ||
    new Set(fulfilledAddonSelectionIds.map((selectionId) => selectionId.trim().toLowerCase()))
      .size !== fulfilledAddonSelectionIds.length
  ) {
    return {
      error: invalidBody("fulfilledAddonSelectionIds entries must be unique UUIDs."),
    };
  }
  if (
    !raw.chargesSettled.every(
      (chargeId): chargeId is string => typeof chargeId === "string" && isUuid(chargeId.trim()),
    )
  ) {
    return { error: invalidBody("chargesSettled entries must be UUIDs.") };
  }
  const chargesSettled = raw.chargesSettled.map((chargeId) => chargeId.trim());
  if (checkoutNotes && checkoutNotes.length > 5000) {
    return { error: invalidBody("checkoutNotes must be 5000 characters or fewer.") };
  }

  return {
    value: {
      propertyId,
      guestBookingId,
      ...metadata.value,
      assignmentId,
      inspectionResults: raw.inspectionResults,
      fulfilledAddonSelectionIds: fulfilledAddonSelectionIds.map((selectionId) =>
        selectionId.trim().toLowerCase(),
      ),
      chargesSettled,
      pendingFlags: toStringArray(raw.pendingFlags),
      checkoutNotes,
      audit: pmsOperationsCommandAudit(request, metadata.value.commandId, "Check out guest"),
    },
  };
}

function toNoShowCommand(
  propertyId: string,
  guestBookingId: string,
  request: FastifyRequest<{ Body: unknown }>,
): { value: PmsNoShowCommand } | { error: PmsOperationsError } {
  const metadata = toOperationalCommandMetadata(request.body, "No-show command");
  if ("error" in metadata) return metadata;
  const raw = request.body as Record<string, unknown>;
  const assignmentId = optionalStringField(raw.assignmentId);
  if (assignmentId) {
    return {
      error: invalidBody("No-show commands are reservation-wide and do not accept assignmentId."),
    };
  }

  return {
    value: {
      propertyId,
      guestBookingId,
      ...metadata.value,
      reason: optionalStringField(raw.reason),
      audit: pmsOperationsCommandAudit(
        request,
        metadata.value.commandId,
        "Mark reservation no-show",
      ),
    },
  };
}

function toManualCancellationCommand(
  propertyId: string,
  guestBookingId: string,
  request: FastifyRequest<{ Querystring: unknown; Body: unknown }>,
): { value: PmsManualCancellationCommand } | { error: PmsOperationsError } {
  if (!objectBody(request.query) || Object.keys(request.query as object).length)
    return { error: invalidBody("Cancellation query fields are not supported.") };
  const metadata = toOperationalCommandMetadata(request.body, "Cancellation command");
  if ("error" in metadata) return metadata;
  if (
    metadata.value.commandId.length > 200 ||
    metadata.value.idempotencyKey.length > 200 ||
    (metadata.value.expectedVersion?.length ?? 0) > 200
  )
    return { error: invalidBody("Cancellation command metadata is too long.") };
  const raw = request.body as Record<string, unknown>;
  if (
    Object.keys(raw).some(
      (key) =>
        ![
          "commandId",
          "idempotencyKey",
          "expectedVersion",
          "reason",
          "guestMessage",
          "accountingDate",
          "retainedCharges",
        ].includes(key),
    ) ||
    !Array.isArray(raw.retainedCharges) ||
    raw.retainedCharges.length > 20 * 366
  )
    return { error: invalidBody("Cancellation command contains unknown or invalid fields.") };
  if (
    raw.guestMessage !== undefined &&
    (typeof raw.guestMessage !== "string" || raw.guestMessage.length > 5000)
  )
    return { error: invalidBody("Message to guest must be text of at most 5000 characters.") };
  const guestMessage =
    typeof raw.guestMessage === "string"
      ? raw.guestMessage.replace(/\r\n?/g, "\n").trim() || undefined
      : undefined;
  const accountingDate = raw.accountingDate === null ? null : stringField(raw.accountingDate);
  const reason = stringField(raw.reason);
  if (!reason) return { error: invalidBody("An internal cancellation reason is required.") };
  const retainedCharges = raw.retainedCharges.map((value) => {
    const charge = objectBody(value);
    const amount = objectBody(charge?.amount);
    if (
      !charge ||
      Object.keys(charge).some((key) => !["linePosition", "stayDate", "amount"].includes(key)) ||
      !amount ||
      Object.keys(amount).some((key) => !["amountDecimal", "currency"].includes(key))
    )
      return null;
    const amountDecimal = stringField(amount.amountDecimal);
    const currency = stringField(amount.currency);
    return Number.isInteger(charge.linePosition) &&
      Number(charge.linePosition) > 0 &&
      typeof charge.stayDate === "string" &&
      isDateOnly(charge.stayDate) &&
      amountDecimal &&
      isMoneyAmount(amountDecimal) &&
      !/^0(?:\.0+)?$/.test(amountDecimal) &&
      currency &&
      /^[A-Z]{3}$/.test(currency)
      ? {
          linePosition: Number(charge.linePosition),
          stayDate: charge.stayDate,
          amount: { amountDecimal, currency },
        }
      : null;
  });
  const chargeKeys = retainedCharges.map(
    (charge) => charge && `${charge.stayDate}:${charge.linePosition}`,
  );
  if (
    retainedCharges.some((charge) => !charge) ||
    new Set(chargeKeys).size !== chargeKeys.length ||
    (retainedCharges.length === 0
      ? accountingDate !== null
      : !accountingDate || !isDateOnly(accountingDate)) ||
    (reason?.length ?? 0) > 1000
  )
    return { error: invalidBody("Cancellation retained-charge evidence is invalid.") };
  return {
    value: {
      propertyId,
      guestBookingId,
      ...metadata.value,
      reason,
      guestMessage,
      accountingDate: accountingDate ?? null,
      retainedCharges: retainedCharges as PmsManualCancellationCommand["retainedCharges"],
      audit: pmsOperationsCommandAudit(request, metadata.value.commandId, "Cancel manual booking"),
    },
  };
}

function toManualRefundCommand(
  propertyId: string,
  guestBookingId: string,
  request: FastifyRequest<{ Querystring: unknown; Body: unknown }>,
): { value: PmsManualRefundCommand } | { error: PmsOperationsError } {
  if (!objectBody(request.query) || Object.keys(request.query as object).length)
    return { error: invalidBody("Refund query fields are not supported.") };
  const metadata = toOperationalCommandMetadata(request.body, "Refund command");
  if ("error" in metadata) return metadata;
  const raw = request.body as Record<string, unknown>;
  if (
    metadata.value.commandId.length > 200 ||
    metadata.value.idempotencyKey.length > 200 ||
    (metadata.value.expectedVersion?.length ?? 0) > 200 ||
    Object.keys(raw).some(
      (key) =>
        ![
          "commandId",
          "idempotencyKey",
          "expectedVersion",
          "paymentEvidenceId",
          "accountingDate",
          "reason",
          "allocations",
        ].includes(key),
    ) ||
    !Array.isArray(raw.allocations) ||
    raw.allocations.length < 1 ||
    raw.allocations.length > 20 * 366
  )
    return { error: invalidBody("Refund command contains unknown or invalid fields.") };
  // VAY-2643: always against the booking as it was read.
  const expectedVersion = metadata.value.expectedVersion;
  if (!expectedVersion)
    return {
      error: invalidBody(
        "Refund requires expectedVersion: the booking's version the refund was read against.",
      ),
    };
  const paymentEvidenceId = stringField(raw.paymentEvidenceId);
  const accountingDate = stringField(raw.accountingDate);
  const reason = optionalStringField(raw.reason);
  const allocations = raw.allocations.map((value) => {
    const allocation = objectBody(value);
    const amount = objectBody(allocation?.amount);
    if (
      !allocation ||
      Object.keys(allocation).some((key) => !["evidenceId", "amount"].includes(key)) ||
      !amount ||
      Object.keys(amount).some((key) => !["amountDecimal", "currency"].includes(key))
    )
      return null;
    const evidenceId = stringField(allocation.evidenceId);
    const amountDecimal = stringField(amount.amountDecimal);
    const currency = stringField(amount.currency);
    return evidenceId &&
      isUuid(evidenceId) &&
      amountDecimal &&
      isMoneyAmount(amountDecimal) &&
      !/^0(?:\.0+)?$/.test(amountDecimal) &&
      currency &&
      /^[A-Z]{3}$/.test(currency)
      ? { evidenceId: evidenceId.toLowerCase(), amount: { amountDecimal, currency } }
      : null;
  });
  if (
    !paymentEvidenceId ||
    !isUuid(paymentEvidenceId) ||
    !accountingDate ||
    !isDateOnly(accountingDate) ||
    (raw.reason !== undefined && reason === undefined) ||
    (reason?.length ?? 0) > 1000 ||
    allocations.some((allocation) => !allocation) ||
    new Set(allocations.map((allocation) => allocation?.evidenceId)).size !== allocations.length
  )
    return { error: invalidBody("Refund payment or allocation evidence is invalid.") };
  return {
    value: {
      propertyId,
      guestBookingId,
      ...metadata.value,
      expectedVersion,
      paymentEvidenceId,
      accountingDate,
      reason,
      allocations: allocations as PmsManualRefundCommand["allocations"],
      audit: pmsOperationsCommandAudit(request, metadata.value.commandId, "Refund manual booking"),
    },
  };
}

function toManualStayCorrectionCommand(
  propertyId: string,
  guestBookingId: string,
  request: FastifyRequest<{ Querystring: unknown; Body: unknown }>,
): { value: PmsManualStayCorrectionCommand } | { error: PmsOperationsError } {
  if (!objectBody(request.query) || Object.keys(request.query as object).length)
    return { error: invalidBody("Stay-correction query fields are not supported.") };
  const metadata = toOperationalCommandMetadata(request.body, "Stay-correction command");
  if ("error" in metadata) return metadata;
  const raw = request.body as Record<string, unknown>;
  if (
    metadata.value.commandId.length > 200 ||
    metadata.value.idempotencyKey.length > 200 ||
    (metadata.value.expectedVersion?.length ?? 0) > 200 ||
    Object.keys(raw).some(
      (key) =>
        !["commandId", "idempotencyKey", "expectedVersion", "accountingDate", "stays"].includes(
          key,
        ),
    ) ||
    !Array.isArray(raw.stays) ||
    raw.stays.length < 1 ||
    raw.stays.length > 20
  )
    return { error: invalidBody("Stay-correction command contains unknown or invalid fields.") };
  const accountingDate = stringField(raw.accountingDate);
  const stays = raw.stays.map((value) => {
    const stay = objectBody(value);
    if (
      !stay ||
      Object.keys(stay).some(
        (key) =>
          !["assignmentId", "position", "roomId", "checkIn", "checkOut", "nightly"].includes(key),
      ) ||
      !Array.isArray(stay.nightly)
    )
      return null;
    const assignmentId = stringField(stay.assignmentId);
    const roomId = stringField(stay.roomId);
    const checkIn = stringField(stay.checkIn);
    const checkOut = stringField(stay.checkOut);
    if (
      !assignmentId ||
      !isUuid(assignmentId) ||
      !roomId ||
      !isUuid(roomId) ||
      !checkIn ||
      !checkOut ||
      !isDateOnly(checkIn) ||
      !isDateOnly(checkOut) ||
      !Number.isInteger(stay.position) ||
      Number(stay.position) < 1
    )
      return null;
    const nights = daysInclusive(checkIn, checkOut) - 1;
    if (nights < 1 || nights > 366 || stay.nightly.length !== nights) return null;
    const nightly = stay.nightly.map((entry, index) => {
      const night = objectBody(entry);
      if (
        !night ||
        Object.keys(night).some(
          (key) => !["stayDate", "amount", "evidenceQuality"].includes(key),
        ) ||
        night.stayDate !== dateOffset(checkIn, index) ||
        !["exact", "inferred", "missing"].includes(String(night.evidenceQuality))
      )
        return null;
      const evidenceQuality = night.evidenceQuality as "exact" | "inferred" | "missing";
      if (evidenceQuality === "missing")
        return night.amount === null
          ? { stayDate: night.stayDate as string, amount: null, evidenceQuality }
          : null;
      const amount = objectBody(night.amount);
      const amountDecimal = stringField(amount?.amountDecimal);
      const currency = stringField(amount?.currency);
      return amount &&
        Object.keys(amount).every((key) => ["amountDecimal", "currency"].includes(key)) &&
        amountDecimal &&
        isMoneyAmount(amountDecimal) &&
        currency &&
        /^[A-Z]{3}$/.test(currency)
        ? {
            stayDate: night.stayDate as string,
            amount: { amountDecimal, currency },
            evidenceQuality,
          }
        : null;
    });
    return nightly.some((night) => !night)
      ? null
      : {
          assignmentId,
          position: Number(stay.position),
          roomId,
          checkIn,
          checkOut,
          nightly: nightly as PmsManualStayCorrectionCommand["stays"][number]["nightly"],
        };
  });
  const positions = stays.map((stay) => stay?.position).sort((a, b) => (a ?? 0) - (b ?? 0));
  if (
    !accountingDate ||
    !isDateOnly(accountingDate) ||
    stays.some((stay) => !stay) ||
    positions.some((position, index) => position !== index + 1) ||
    new Set(stays.map((stay) => stay?.assignmentId)).size !== stays.length
  )
    return { error: invalidBody("Stay-correction stay or nightly evidence is invalid.") };
  return {
    value: {
      propertyId,
      guestBookingId,
      ...metadata.value,
      accountingDate,
      stays: stays as PmsManualStayCorrectionCommand["stays"],
      audit: pmsOperationsCommandAudit(
        request,
        metadata.value.commandId,
        "Correct manual booking stays",
      ),
    },
  };
}

function toManualPriceCorrectionCommand(
  propertyId: string,
  guestBookingId: string,
  request: FastifyRequest<{ Querystring: unknown; Body: unknown }>,
): { value: PmsManualPriceCorrectionCommand } | { error: PmsOperationsError } {
  if (!objectBody(request.query) || Object.keys(request.query as object).length)
    return { error: invalidBody("Price-correction query fields are not supported.") };
  const metadata = toOperationalCommandMetadata(request.body, "Price-correction command");
  if ("error" in metadata) return metadata;
  const raw = request.body as Record<string, unknown>;
  if (
    metadata.value.commandId.length > 200 ||
    metadata.value.idempotencyKey.length > 200 ||
    (metadata.value.expectedVersion?.length ?? 0) > 200 ||
    Object.keys(raw).some(
      (key) =>
        ![
          "commandId",
          "idempotencyKey",
          "expectedVersion",
          "accountingDate",
          "reason",
          "pricing",
          "addOns",
        ].includes(key),
    )
  )
    return { error: invalidBody("Price-correction command contains unknown or invalid fields.") };
  const accountingDate = stringField(raw.accountingDate);
  const reason = optionalStringField(raw.reason);
  const pricing = raw.pricing === undefined ? undefined : objectBody(raw.pricing);
  const parsed = pricing && parseManualPriceCorrectionPricing(pricing);
  const addOns =
    raw.addOns === undefined ? undefined : parseManualAddonPriceCorrections(raw.addOns);
  if (
    !accountingDate ||
    !isDateOnly(accountingDate) ||
    (raw.reason !== undefined && reason === undefined) ||
    (reason?.length ?? 0) > 1000 ||
    (raw.pricing !== undefined && !parsed) ||
    (raw.addOns !== undefined && !addOns) ||
    (!parsed && !addOns)
  )
    return { error: invalidBody("Price-correction pricing evidence is invalid.") };
  return {
    value: {
      propertyId,
      guestBookingId,
      ...metadata.value,
      accountingDate,
      reason,
      ...(parsed ? { pricing: parsed } : {}),
      ...(addOns ? { addOns } : {}),
      audit: pmsOperationsCommandAudit(
        request,
        metadata.value.commandId,
        "Correct manual booking prices",
      ),
    },
  };
}

function parseManualPriceCorrectionPricing(
  pricing: Record<string, unknown>,
): PmsManualPriceCorrectionCommand["pricing"] | null {
  if (pricing.kind === "exact") {
    if (
      Object.keys(pricing).some((key) => !["kind", "nights"].includes(key)) ||
      !Array.isArray(pricing.nights) ||
      pricing.nights.length < 1 ||
      pricing.nights.length > 20 * 366
    )
      return null;
    const nights = pricing.nights.map((value) => {
      const night = objectBody(value);
      if (
        !night ||
        Object.keys(night).some((key) => !["targetEvidenceId", "replacementAmount"].includes(key))
      )
        return null;
      const targetEvidenceId = stringField(night.targetEvidenceId);
      const replacementAmount = parsePriceCorrectionMoney(night.replacementAmount);
      return targetEvidenceId && isUuid(targetEvidenceId) && replacementAmount
        ? { targetEvidenceId: targetEvidenceId.toLowerCase(), replacementAmount }
        : null;
    });
    if (
      nights.some((night) => !night) ||
      new Set(nights.map((night) => night?.targetEvidenceId)).size !== nights.length
    )
      return null;
    return { kind: "exact", nights: nights as NonNullable<(typeof nights)[number]>[] };
  }
  if (
    pricing.kind !== "equal_inferred" ||
    Object.keys(pricing).some(
      (key) => !["kind", "targetEvidenceIds", "replacementTotal"].includes(key),
    ) ||
    !Array.isArray(pricing.targetEvidenceIds) ||
    pricing.targetEvidenceIds.length < 1 ||
    pricing.targetEvidenceIds.length > 20 * 366
  )
    return null;
  const targetEvidenceIds = pricing.targetEvidenceIds.map((value) =>
    stringField(value)?.toLowerCase(),
  );
  const replacementTotal = parsePriceCorrectionMoney(pricing.replacementTotal);
  return targetEvidenceIds.every((id) => id && isUuid(id)) &&
    new Set(targetEvidenceIds).size === targetEvidenceIds.length &&
    replacementTotal
    ? { kind: "equal_inferred", targetEvidenceIds: targetEvidenceIds as string[], replacementTotal }
    : null;
}

function parseManualAddonPriceCorrections(
  value: unknown,
): NonNullable<PmsManualPriceCorrectionCommand["addOns"]> | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > 20 * 366) return null;
  const addOns = value.map((item) => {
    const addOn = objectBody(item);
    if (
      !addOn ||
      Object.keys(addOn).some((key) => !["targetEvidenceId", "replacementAmount"].includes(key))
    )
      return null;
    const targetEvidenceId = stringField(addOn.targetEvidenceId);
    const replacementAmount = parsePriceCorrectionMoney(addOn.replacementAmount);
    return targetEvidenceId && isUuid(targetEvidenceId) && replacementAmount
      ? { targetEvidenceId: targetEvidenceId.toLowerCase(), replacementAmount }
      : null;
  });
  return addOns.some((addOn) => !addOn) ||
    new Set(addOns.map((addOn) => addOn?.targetEvidenceId)).size !== addOns.length
    ? null
    : (addOns as NonNullable<PmsManualPriceCorrectionCommand["addOns"]>);
}

function parsePriceCorrectionMoney(value: unknown): PmsMoney | null {
  const money = objectBody(value);
  if (!money || Object.keys(money).some((key) => !["amountDecimal", "currency"].includes(key)))
    return null;
  const amountDecimal = stringField(money.amountDecimal);
  const currency = stringField(money.currency);
  return amountDecimal &&
    /^(0|[1-9]\d{0,14})(?:\.\d{1,4})?$/.test(amountDecimal) &&
    currency &&
    /^[A-Z]{3}$/.test(currency)
    ? { amountDecimal, currency }
    : null;
}

function dateOffset(from: string, days: number): string {
  const date = new Date(`${from}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function requestsRetainedCharge(body: unknown): boolean {
  const charges = objectBody(body)?.retainedCharges;
  return !Array.isArray(charges) || charges.length > 0;
}

function toOperationalCommandMetadata(
  body: unknown,
  commandName: string,
):
  | { value: { commandId: string; idempotencyKey: string; expectedVersion?: string } }
  | { error: PmsOperationsError } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { error: invalidBody(`${commandName} body must be an object.`) };
  }
  const raw = body as Record<string, unknown>;
  const commandId = stringField(raw.commandId);
  const idempotencyKey = stringField(raw.idempotencyKey);
  const expectedVersion = optionalStringField(raw.expectedVersion);
  if (
    !commandId ||
    !idempotencyKey ||
    (raw.expectedVersion !== undefined && expectedVersion === undefined)
  ) {
    return { error: invalidBody(`${commandName} requires commandId and idempotencyKey.`) };
  }
  return {
    value: {
      commandId,
      idempotencyKey,
      expectedVersion,
    },
  };
}

function pmsOperationsCommandAudit(
  request: FastifyRequest,
  commandId: string,
  reason: string,
): PmsOperationsCommandAudit {
  const authContext = request.authContext;
  const now = new Date().toISOString();
  return {
    actor: authContext
      ? {
          kind: "user",
          userId: authContext.actor.internalUserId,
          organizationId: authContext.selectedOrganization.organizationId,
        }
      : { kind: "system", service: "apps/api" },
    requestId: authContext?.audit.requestId ?? commandId,
    correlationId: authContext?.audit.correlationId,
    reason,
    requestedAt: authContext?.audit.receivedAt ?? now,
  };
}

function toLinkedInventoryGroupPutCommand(
  propertyId: string,
  request: FastifyRequest<{ Body: unknown }>,
  groupId?: string,
):
  | {
      value: import("../domains/pmsLinkedInventoryGroupRepository.js").PmsLinkedInventoryGroupPutCommand;
    }
  | { error: PmsOperationsError } {
  const body = objectBody(request.body);
  const commandId = body && stringField(body.commandId);
  const idempotencyKey = body && stringField(body.idempotencyKey);
  const name = body && stringField(body.name);
  const memberRoomTypeIds = body && strictStringArray(body.memberRoomTypeIds);
  const expectedRevision = body && optionalPositiveInteger(body.expectedRevision);
  if (
    !body ||
    !commandId ||
    !idempotencyKey ||
    !name ||
    !memberRoomTypeIds ||
    commandId.length > 200 ||
    idempotencyKey.length > 200 ||
    name.length > 200 ||
    memberRoomTypeIds.length < 2 ||
    !memberRoomTypeIds.every(isUuid) ||
    (groupId !== undefined && (!isUuid(groupId) || expectedRevision === undefined))
  ) {
    return {
      error: invalidBody(
        "Linked inventory group requires commandId, idempotencyKey, name, two room type IDs, and the current revision when replacing.",
      ),
    };
  }
  return {
    value: {
      propertyId,
      groupId,
      commandId,
      idempotencyKey,
      name,
      memberRoomTypeIds,
      expectedRevision,
      audit: pmsOperationsCommandAudit(
        request,
        commandId,
        groupId ? "Replace linked inventory group" : "Create linked inventory group",
      ),
    },
  };
}

function toLinkedInventoryGroupDeleteCommand(
  propertyId: string,
  request: FastifyRequest<{ Body: unknown }>,
  groupId: string,
):
  | {
      value: import("../domains/pmsLinkedInventoryGroupRepository.js").PmsLinkedInventoryGroupDeleteCommand;
    }
  | { error: PmsOperationsError } {
  const body = objectBody(request.body);
  const commandId = body && stringField(body.commandId);
  const idempotencyKey = body && stringField(body.idempotencyKey);
  const expectedRevision = body && optionalPositiveInteger(body.expectedRevision);
  if (
    !isUuid(groupId) ||
    !commandId ||
    !idempotencyKey ||
    commandId.length > 200 ||
    idempotencyKey.length > 200 ||
    expectedRevision === undefined
  ) {
    return {
      error: invalidBody(
        "Linked inventory group delete requires commandId, idempotencyKey, group ID, and current revision.",
      ),
    };
  }
  return {
    value: {
      propertyId,
      groupId,
      commandId,
      idempotencyKey,
      expectedRevision,
      audit: pmsOperationsCommandAudit(request, commandId, "Delete linked inventory group"),
    },
  };
}

function sendLinkedInventoryGroupCommandError(
  reply: FastifyReply,
  result: Exclude<PmsLinkedInventoryGroupCommandResult, { ok: true }>,
): FastifyReply {
  return sendPmsOperationsError(reply, {
    statusCode: result.statusCode,
    code: result.code,
    category:
      result.statusCode === 400
        ? "validation"
        : result.statusCode === 404
          ? "not_found"
          : "conflict",
    message: result.message,
  });
}

function bookingGuestPiiAudit(
  request: FastifyRequest,
  commandId: string,
  reason: string,
): BookingAdditionalGuestCreateCommand["audit"] {
  const authContext = request.authContext!;
  return {
    actorUserId: authContext.actor.internalUserId,
    actorOrganizationId: authContext.selectedOrganization.organizationId,
    requestId: authContext.audit.requestId,
    correlationId: authContext.audit.correlationId ?? commandId,
    source: "pms_operations",
    reason,
  };
}

function isOperationalStatus(value: string | undefined): value is PmsOperationalStatus {
  return (
    value === "assigned" ||
    value === "checked_in" ||
    value === "in_house" ||
    value === "checked_out"
  );
}

function inferAssignmentAction(
  raw: Record<string, unknown>,
  explicitAction: string | undefined,
): PmsAssignmentCommandAction | undefined {
  if (
    explicitAction === "assign" ||
    explicitAction === "move" ||
    explicitAction === "unassign" ||
    explicitAction === "swap"
  ) {
    return explicitAction;
  }
  if (raw.roomId === null) return "unassign";
  if (typeof raw.targetAssignmentId === "string" || typeof raw.targetPosition === "number") {
    return "swap";
  }
  if (typeof raw.roomId === "string" && raw.roomId.trim()) return "assign";
  return undefined;
}

function invalidAssignmentBodyError(message: string): PmsOperationsError {
  return {
    statusCode: 400,
    code: "invalid_body",
    category: "validation",
    message,
  };
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function optionalStringField(value: unknown): string | undefined {
  return value === undefined ? undefined : stringField(value);
}

function nullableStringField(value: unknown): string | null | undefined {
  if (value === null) return null;
  return optionalStringField(value);
}

function optionalPositiveInteger(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^[1-9]\d*$/.test(value)
        ? Number(value)
        : Number.NaN;
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : undefined;
}

function optionalNonNegativeInteger(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .map((item) => item.trim());
}

function strictStringArray(value: unknown): string[] | undefined {
  if (
    !Array.isArray(value) ||
    value.some((item) => typeof item !== "string" || item.trim().length === 0)
  ) {
    return undefined;
  }
  return value.map((item) => item.trim());
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function clampInteger(
  raw: string | undefined,
  defaultValue: number,
  min: number,
  max: number,
): number {
  if (!raw) return defaultValue;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return defaultValue;
  return Math.min(max, Math.max(min, parsed));
}

function hasBalancedCalendarCounts(day: PmsCalendarDay): boolean {
  const counts = [
    day.totalCount,
    day.assignedCount,
    day.occupiedCount,
    day.blockedCount,
    day.availableCount,
  ];
  return (
    counts.every((count) => Number.isSafeInteger(count) && count >= 0) &&
    day.availableCount + day.assignedCount + day.blockedCount <= day.totalCount &&
    (day.status !== "closed" || day.availableCount === 0) &&
    day.occupiedCount <= day.assignedCount
  );
}

function isDateOnly(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function daysInclusive(from: string, to: string): number {
  const fromTime = Date.parse(`${from}T00:00:00.000Z`);
  const toTime = Date.parse(`${to}T00:00:00.000Z`);
  if (!Number.isFinite(fromTime) || !Number.isFinite(toTime)) return 0;
  return Math.floor((toTime - fromTime) / 86_400_000) + 1;
}

export function toPmsOperationsAccessError(
  error: unknown,
  request: FastifyRequest,
  propertyId: string,
): PmsOperationsError | null {
  if (!isStatusError(error)) return null;

  if (error.statusCode === 401) {
    return {
      statusCode: 401,
      code: "unauthenticated",
      category: "authentication",
      message: "A valid access token is required.",
    };
  }

  if (error.statusCode !== 403) return null;

  const code = toPmsOperationsAuthorizationCode(error.message, request, propertyId);
  return {
    statusCode: 403,
    code,
    category: "authorization",
    message: toPmsOperationsAuthorizationMessage(code),
  };
}

function toPmsOperationsAuthorizationCode(
  message: string,
  request: FastifyRequest,
  propertyId: string,
): PmsOperationsAuthorizationErrorCode {
  const normalized = message.toLowerCase();
  if (normalized.includes("permission")) return "missing_permission";
  if (normalized.includes("entitlement")) {
    return hasInactivePmsOperationsEntitlement(request, propertyId)
      ? "inactive_entitlement"
      : "missing_entitlement";
  }
  return "missing_resource_access";
}

function toPmsOperationsAuthorizationMessage(code: PmsOperationsAuthorizationErrorCode): string {
  switch (code) {
    case "missing_permission":
      return "Missing required PMS operations permission.";
    case "inactive_entitlement":
      return "PMS property-management entitlement is not active.";
    case "missing_entitlement":
      return "Missing active PMS property-management entitlement.";
    case "missing_resource_access":
      return "Missing PMS property access.";
  }
}

function hasInactivePmsOperationsEntitlement(request: FastifyRequest, propertyId: string): boolean {
  return (
    request.authContext?.entitlements.some((entitlement) => {
      if (entitlement.product !== "pms" || entitlement.key !== "property-management") {
        return false;
      }
      if (entitlement.status === "active") return false;
      if (!entitlement.resource) return true;
      return (
        entitlement.resource.product === "pms" &&
        entitlement.resource.resourceType === "pms_property" &&
        entitlement.resource.resourceId === propertyId
      );
    }) ?? false
  );
}

function isStatusError(error: unknown): error is Error & { statusCode: number } {
  return (
    error instanceof Error &&
    "statusCode" in error &&
    typeof (error as { statusCode?: unknown }).statusCode === "number"
  );
}
