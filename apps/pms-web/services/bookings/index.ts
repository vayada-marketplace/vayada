import { ApiErrorResponse } from "../api/client";
import { pmsOperationsClient, pmsOperationsRequestOptions } from "../api/pmsOperationsClient";
import { propertyEndpoint, resolveSelectedPmsPropertyId } from "../api/pmsPropertyClient";
import { unsupportedPmsNextStackFeature } from "../api/unsupported";
import type { CheckinStepType } from "@/services/settings";
import type { GuestNote } from "@/services/guests";

export type NoShowReport = {
  eligible: boolean;
  reason: string | null;
  localNoShow: boolean;
  status: "not_reported" | "pending" | "submitted" | "action_required";
  retryable: boolean;
  waivedFees: boolean | null;
};

export const HIDDEN_GUEST_CONTACT = "Hidden until you accept";

export interface AssignedRoom {
  assignmentId: string | null;
  roomId: string | null;
  roomNumber: string | null;
  position: number;
  roomTypeId: string;
}

export type AssignmentSelector = { assignmentId: string } | { position: number };

// prettier-ignore
export type BookingExpectedPaymentMethod = "unknown" | "pay_at_property" | "bank_transfer" | "manual_card" | "cash" | "other";

export type BookingRefundTier = { minDaysBeforeCheckIn: number; refundPercent: number };

/** Cancellation terms a stay was booked under (VAY-2089). Flexible terms are free until the
 * deadline, or, for partial-refund terms, refund by notice period (longest first); after that
 * the whole stay is chargeable. */
export type BookingCancellationTerms =
  | { kind: "non_refundable" }
  | { kind: "flexible"; freeCancellationDays: number; refundTiers: BookingRefundTier[] | null };

export interface BookingStay {
  position: number;
  roomName: string;
  ratePlanName: string | null;
  roomNumber: string | null;
  checkIn: string | null;
  checkOut: string | null;
  adults: number | null;
  children: number | null;
  /** Recorded child ages, when known; target-rate move quotes need them. */
  childAgesAtCheckIn?: number[] | null;
  /** A manual stay priced with a custom nightly rate: no rate plan and no published offer. */
  customRate?: boolean;
  /** Terms of the offer a manual stay was booked on; null when none were recorded. */
  cancellation?: BookingCancellationTerms | null;
  nightly: Array<{
    appliedAmount: number | null;
    currency: string | null;
    evidenceQuality: "exact" | "inferred" | "missing";
  }>;
}

/** What a pricing-v2 stay's booked terms keep on cancellation (VAY-2100), in minor units. */
export type BookingCancellationOutcome = {
  daysBeforeCheckIn: number;
  totalMinor: string;
  refundMinor: string;
  retainedMinor: string;
};

/** The refund back to the guest's card after a paid card stay was cancelled (VAY-2205). */
export type BookingCardRefund = {
  status: "pending" | "succeeded" | "failed";
  /** Two-decimal amount in `currency`. */
  amount: string;
  currency: string;
  requestedBy: "guest" | "host";
  /** Stripe's reason when the refund failed, e.g. "expired_or_canceled_card". */
  failureReason: string | null;
  createdAt: string;
  settledAt: string | null;
  /** What the guest paid by card (two decimals), when the API says. */
  paidAmount?: string | null;
};

/** VAY-2560: a status change an AI asked for and a person said Yes to. */
export type BookingMadeByAi = {
  change:
    | "cancelled"
    | "declined"
    | "dates_changed"
    | "change_request_approved"
    | "change_request_declined"
    | "extras_accepted"
    | "extras_declined"
    | "marked_paid";
  /** Who said yes; null when their name isn't known. */
  approvedBy: string | null;
  at: string;
};

export interface Booking {
  mealDescription?: string | null;
  /** Its cancellation, decline or date changes made by AI, oldest first (Booking Detail only). */
  madeByAi?: BookingMadeByAi[];
  /** Recorded when the guest's cancellation applied the booked terms. */
  cancellationOutcome?: BookingCancellationOutcome | null;
  cardRefund?: BookingCardRefund | null;
  /** When the booking was made, when the PMS sends it (Booking Detail, VAY-2392). */
  bookedAt?: string | null;
  id: string;
  bookingReference: string;
  roomTypeId: string;
  roomName: string;
  roomMaxOccupancy: number;
  totalRoomCapacity: number;
  guestFirstName: string;
  guestLastName: string;
  guestEmail: string;
  guestPhone: string;
  guestCountry: string;
  guestCountryRaw: string | null;
  guestCountryReviewRequired: boolean;
  guestGender: string;
  guestDateOfBirth: string | null;
  guestPassportNumber: string;
  specialRequests: string;
  checkIn: string;
  checkOut: string;
  nights: number;
  adults: number;
  children: number;
  nightlyRate: number;
  /** Sum of the recorded nightly room prices of every stay; null when a night has none. */
  recordedRoomCharges?: number | null;
  /** The recorded nightly prices differ, so `nightlyRate` is only their average. */
  nightlyRateVaries?: boolean;
  numberOfRooms: number;
  amountStatus?: "recorded" | "unverified";
  totalAmount: number;
  depositRequired: boolean;
  depositPercentage: number | null;
  depositAmount: number;
  balanceAmount: number;
  currency: string;
  status:
    | "pending"
    | "confirmed"
    | "checked_in"
    | "in_house"
    | "checked_out"
    | "cancelled"
    | "declined"
    | "expired"
    | "no_show";
  roomId: string | null;
  roomNumber: string | null;
  // VAY-403: every physical room the booking occupies — the primary
  // (position 0) plus any extra rooms of a multi-room reservation.
  assignedRooms: AssignedRoom[];
  stays: BookingStay[];
  channel: string;
  paymentMethod: string | null;
  expectedPaymentMethod: BookingExpectedPaymentMethod;
  paymentStatus: string | null;
  paymentBreakdown?: {
    grossAmount: number;
    stripeFee: number;
    vayadaCommission: number;
    netPayout: number;
    currency: string;
  } | null;
  checkInPendingFlags: string[];
  checkedInAt: string | null;
  checkedOutAt: string | null;
  hostResponseDeadline: string | null;
  /** The guest pays the hotel directly; "mark paid" confirms the booking, there is no accept step. */
  awaitingPaymentConfirmation: boolean;
  /** VAY-2545: booked from a Concierge offer, with the offer's perk the hotel gives free. */
  conciergeOffer?: { channel: "instagram"; perk: string | null } | null;
  platformFeeAmount: number | null;
  propertyPayoutAmount: number | null;
  addonIds: string[];
  addonNames: string[];
  addonTotal: number;
  addonQuantities: Record<string, number>;
  addonDates: Record<string, string[]>;
  /** What check-out marks fulfilled, one entry per extra: a per-night extra's nights are one entry
   * with all its add-on lines (VAY-2409). */
  addonSelections?: Array<{
    selectionIds: string[];
    addonId: string;
    name: string;
    quantity: number;
    /** The days it happens on; none for an extra without a day. */
    dates: string[];
  }>;
  estimatedArrivalTime: string | null;
  numberOfGuests: number | null;
  guestWithdrawn: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface BookingAddon {
  id: string;
  name: string;
  description: string;
  price: number;
  currency: string;
  category: string;
  perPerson?: boolean | null;
  perNight?: boolean | null;
  /** New Booking only (VAY-2417): a transfer's group size per vehicle, and the most per booking. */
  maxGuests?: number | null;
  maxQuantity?: number;
}

export interface BookingListResponse {
  bookings: Booking[];
  total: number;
  limit: number;
  offset: number;
}

export type BookingListParams = Record<string, string | number | undefined> & {
  status?: string;
  search?: string;
  limit?: number;
  offset?: number;
};

function commandMetadata(prefix: string): { commandId: string; idempotencyKey: string } {
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const commandId = `${prefix}:${random}`;
  return { commandId, idempotencyKey: commandId };
}

function bookingLifecycleCommand(
  action: "accept" | "mark-paid",
  guestBookingId: string,
): { commandId: string; idempotencyKey: string } {
  const commandId = `pms.booking.${action}:${encodeURIComponent(guestBookingId)}:v1`;
  return { commandId, idempotencyKey: commandId };
}

function bookingChangeDecisionCommand(
  decision: "accept" | "decline",
  guestBookingId: string,
  changeRequestId: string,
): { commandId: string; idempotencyKey: string } {
  const commandId = [
    "booking.change",
    decision,
    encodeURIComponent(guestBookingId),
    encodeURIComponent(changeRequestId),
  ].join(":");
  return { commandId, idempotencyKey: commandId };
}

async function reservationEndpoint(guestBookingId: string, suffix = ""): Promise<string> {
  const propertyId = await resolveSelectedPmsPropertyId("updating booking");
  return propertyEndpoint(
    propertyId,
    `reservations/${encodeURIComponent(guestBookingId)}${suffix}`,
  );
}

async function bookingChangeRequestEndpoint(guestBookingId: string): Promise<string> {
  const propertyId = await resolveSelectedPmsPropertyId("reviewing booking changes");
  return `/api/pms/properties/${encodeURIComponent(propertyId)}/reservations/${encodeURIComponent(guestBookingId)}/change-request`;
}

async function bookingChangeDecisionEndpoint(
  guestBookingId: string,
  changeRequestId: string,
  decision: "accept" | "decline",
): Promise<string> {
  return `${await bookingChangeRequestEndpoint(guestBookingId)}/${encodeURIComponent(changeRequestId)}/${decision}`;
}

async function bookingExtrasRequestEndpoint(guestBookingId: string, suffix = ""): Promise<string> {
  const propertyId = await resolveSelectedPmsPropertyId("reviewing extras requests");
  return `/api/pms/properties/${encodeURIComponent(propertyId)}/reservations/${encodeURIComponent(guestBookingId)}/extras-request${suffix}`;
}

type BookingChangeRequestApi = Omit<BookingChangeRequest, "status"> & {
  status: BookingChangeRequest["status"] | "accepted" | "canceled";
};

function normalizeBookingChangeRequest(
  request: BookingChangeRequestApi | null,
): BookingChangeRequest | null {
  if (!request) return null;
  const status =
    request.status === "accepted"
      ? "approved"
      : request.status === "canceled"
        ? "cancelled"
        : request.status;
  return { ...request, status };
}

async function refreshBooking(guestBookingId: string): Promise<Booking> {
  return pmsOperationsBookingsReadService.get(guestBookingId);
}

function findAssignedRoom(
  assignedRooms: AssignedRoom[],
  selector?: AssignmentSelector,
): AssignedRoom | undefined {
  if (!selector) return assignedRooms[0];
  return "assignmentId" in selector
    ? assignedRooms.find((assignment) => assignment.assignmentId === selector.assignmentId)
    : assignedRooms.find((assignment) => assignment.position === selector.position);
}

function toCheckoutCharge(charge: PmsCheckoutCharge, bookingId: string): CheckoutCharge {
  return {
    id: charge.chargeId,
    bookingId,
    label: charge.label,
    amount: moneyAmount(charge.amount),
    originalAmount: moneyAmount(charge.originalAmount),
    status: charge.status === "void" ? "waived" : charge.status,
    createdAt: charge.createdAt,
    settledAt: charge.settledAt,
    waivedAt: charge.waivedAt,
  };
}

function toBookingNote(note: PmsPrivateNote, bookingId: string): BookingNote {
  return {
    id: note.noteId,
    bookingId,
    authorUserId: note.authorUserId ?? "",
    authorName: note.authorDisplayName,
    body: note.body,
    source: "booking-detail",
    createdAt: note.createdAt,
    editedByUserId: note.auditMetadata.editedByUserId,
    editedByName: note.auditMetadata.editedByDisplayName,
    editedAt: note.auditMetadata.editedAt,
  };
}

function toAdditionalGuest(guest: PmsBookingGuestPii, position: number): BookingAdditionalGuest {
  return {
    id: guest.guestId,
    bookingId: guest.guestBookingId,
    position,
    firstName: guest.firstName,
    lastName: guest.lastName,
    gender: "",
    nationality: guest.countryCode ?? "",
    dateOfBirth: null,
    email: guest.email ?? "",
    phone: guest.phone ?? "",
    guestContactHidden:
      guest.email === HIDDEN_GUEST_CONTACT && guest.phone === HIDDEN_GUEST_CONTACT,
    passportNumber: "",
    roomPosition: null,
    createdAt: "",
    updatedAt: "",
  };
}

type PmsOperationsMoney = {
  amountDecimal: string;
  currency: string;
};

type PmsOperationsRoomType = {
  roomTypeId: string;
  name: string;
  occupancyLimits: Record<string, number>;
  baseRate: PmsOperationsMoney;
  ratePlans?: Array<{ ratePlanId: string; name: string }>;
};

type PmsOperationalReservation = {
  guestBookingId: string;
  bookingReference: string;
  status: string;
  source: "direct_booking" | "channel" | "manual" | "migration";
  stay: { checkIn: string; checkOut: string; adults: number; children: number };
  primaryGuest: {
    displayName: string;
    email: string | null;
    phone: string | null;
    countryCode: string | null;
    specialRequests?: string | null;
    countryCodeRaw?: string | null;
    countryCodeReviewRequired?: boolean;
  };
  addOns?: Array<{
    selectionId?: string;
    addonId: string;
    name: string;
    quantity: number;
    /** VAY-2391: the days this line is for; none for an extra without a day. */
    serviceDates?: string[];
  }>;
  assignments: Array<{
    assignmentId?: string | null;
    roomTypeId: string;
    roomId: string | null;
    roomNumber: string | null;
    position: number;
    channel: string;
    ratePlanId: string | null;
    /** Published pricing-v2 offer of a manual stay; rate_plan_id stays empty for those. */
    pricingOfferId?: string | null;
    childAgesAtCheckIn?: number[] | null;
    bookedCancellation?:
      | { kind: "non_refundable" }
      | {
          kind: "flexible";
          terms: {
            freeCancellationDeadlineDays: number;
            flexibleCancellationType?: "free" | "partial_refund";
            partialRefundCancelWindowDays?: number;
            partialRefundAmountPercent?: number;
            partialRefundTiers?: BookingRefundTier[];
          };
        }
      | null;
    stay?: { checkIn: string; checkOut: string; adults: number; children: number };
    nightly?: Array<{
      serviceDate: string;
      applied: PmsOperationsMoney | null;
      evidenceQuality: "exact" | "inferred" | "missing";
    }>;
  }>;
  checkin: { completedAt: string | null; pendingFlags: string[] };
  checkout: { completedAt: string | null; pendingFlags: string[] };
  cancellationOutcome?: BookingCancellationOutcome | null;
  cardRefund?: BookingCardRefund;
  /** When the booking was made; Booking Detail only (VAY-2392). */
  bookedAt?: string;
  /** VAY-2560: AI changes a person said Yes to; Booking Detail only, when there are any. */
  madeByAi?: BookingMadeByAi[];
  mealDescription?: string | null;
  bookedOffer?: { roomTypeId: string; roomName: string };
  roomLines?: Array<{
    roomTypeId: string;
    roomName: string;
    roomCount: number;
    guests: Array<{ adults: number; children: number }>;
    rateSummary: Record<string, unknown>;
  }>;
  roomCount?: number;
  pricing?: {
    amountStatus?: "recorded" | "unverified";
    totalAmount: PmsOperationsMoney;
    balanceAmount: PmsOperationsMoney;
  };
  payment?: {
    method: string | null;
    expectedMethod?: BookingExpectedPaymentMethod;
    status: string;
    breakdown?: {
      grossAmount: PmsOperationsMoney;
      stripeFee: PmsOperationsMoney;
      vayadaCommission: PmsOperationsMoney;
      netPayout: PmsOperationsMoney;
    };
  };
  hostResponseDeadlineAt?: string | null;
  /** Bank transfer or PayPal from the booking page: the hotel confirms the payment (VAY-2139). */
  awaitingHotelPaymentConfirmation?: boolean;
  /** VAY-2545: present only for a booking from a Concierge offer. */
  conciergeOffer?: { channel: "instagram"; perk: string | null };
};

type PmsOperationsListResponse<T> = {
  contractVersion: "pms-operations.v1";
  propertyId: string;
  items: T[];
  sourceFreshness: Record<string, string | number | boolean | null>;
};

type PmsOperationsReservationListResponse = PmsOperationsListResponse<PmsOperationalReservation> & {
  pagination: {
    total: number;
    limit: number;
    offset: number;
  };
};

type PmsOperationsReservationDetailResponse = {
  contractVersion: "pms-operations.v1";
  propertyId: string;
  item: PmsOperationalReservation & { additionalGuests?: PmsBookingGuestPii[] };
  sourceFreshness: Record<string, string | number | boolean | null>;
};

type PmsOperationsCommandResponse = {
  contractVersion: "pms-operations.v1";
  propertyId: string;
  reservation: PmsOperationalReservation;
};

type PmsPrimaryGuestNationalityCommandResponse = {
  primaryGuest: PmsBookingGuestPii;
};

type PmsPrivateNote = {
  noteId: string;
  body: string;
  authorUserId: string | null;
  authorDisplayName: string;
  createdAt: string;
  auditMetadata: {
    editedByUserId: string | null;
    editedByDisplayName: string | null;
    editedAt: string | null;
  };
};

type PmsPrivateNotesResponse = {
  items: PmsPrivateNote[];
};

type PmsCheckoutCharge = {
  chargeId: string;
  label: string;
  amount: PmsOperationsMoney;
  originalAmount: PmsOperationsMoney;
  status: "pending" | "paid" | "waived" | "void";
  createdAt: string;
  settledAt: string | null;
  waivedAt: string | null;
};

type PmsCheckoutChargesResponse = {
  items: PmsCheckoutCharge[];
};

type PmsCheckoutChargeCommandResponse = {
  charge: PmsCheckoutCharge;
};

type PmsBookingGuestPii = {
  guestId: string;
  guestBookingId: string;
  displayName: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  countryCode: string | null;
  countryCodeRaw: string | null;
  countryCodeReviewRequired: boolean;
};

type PmsAdditionalGuestsResponse = {
  items: PmsBookingGuestPii[];
};

export interface PaymentSettings {
  stripeConnectAccountId: string | null;
  stripeConnectOnboarded: boolean;
  platformFeeType: string;
  platformFeeValue: number;
  payAtPropertyEnabled: boolean;
  onlineCardPayment: boolean;
  bankTransfer: boolean;
  xenditPaymentsEnabled: boolean;
  paymentProvider: "stripe" | "xendit" | "vayada";
  xenditChannelCode: string | null;
  xenditAccountNumber: string | null;
  xenditAccountHolderName: string | null;
  defaultCurrency: string;
}

export interface CancellationPolicy {
  freeCancellationDays: number;
  partialRefundPct: number;
}

export interface PaymentSettingsResponse {
  paymentSettings: PaymentSettings;
  cancellationPolicy: CancellationPolicy;
}

export interface BookingNote {
  id: string;
  bookingId: string;
  authorUserId: string;
  authorName: string;
  body: string;
  source: "check-in" | "check-out" | "booking-detail" | null;
  createdAt: string;
  editedByUserId: string | null;
  editedByName: string | null;
  editedAt: string | null;
}

export interface BookingAdditionalGuest {
  id: string;
  bookingId: string;
  position: number;
  firstName: string;
  lastName: string;
  gender: string;
  nationality: string;
  dateOfBirth: string | null;
  email: string;
  phone: string;
  guestContactHidden: boolean;
  passportNumber: string;
  /** Which of the booking's rooms this guest is assigned to.
   * 0 = primary room, 1..N-1 = extras, null = unassigned. */
  roomPosition: number | null;
  createdAt: string;
  updatedAt: string;
}

/** What staff record per guest at check-in (VAY-2373); the API's shape, field for field. */
export type GuestDocumentType = "passport" | "national_id" | "driving_licence" | "other";
export type GuestGender = "female" | "male" | "other" | "prefer_not_to_say";
export interface GuestRegistrationFields {
  /** The booked room's assignment the guest sleeps in. */
  assignmentId: string | null;
  dateOfBirth: string | null;
  documentType: GuestDocumentType | null;
  documentNumber: string | null;
  gender: GuestGender | null;
  staffNotes: string | null;
}
export interface GuestRegistration extends GuestRegistrationFields {
  guestId: string;
  role: "booker" | "primary_guest" | "additional_guest";
  /** Filled fields, also when the reader may not see the ID values. */
  filledFields: Array<keyof GuestRegistrationFields>;
  updatedAt: string | null;
}
export interface GuestRegistrationsResponse {
  guestBookingId: string;
  canReadIdentity: boolean;
  guests: GuestRegistration[];
}

/** A reservation's guest with their guest record (VAY-2420), names as on this booking. */
export interface ReservationGuestProfile {
  bookingGuestId: string;
  role: "booker" | "primary_guest" | "additional_guest";
  firstName: string;
  lastName: string;
  /** Null only for a draft booking. */
  guestProfileId: string | null;
  /** The guest record's reservations at the properties this user may open. */
  reservations: number;
  /** The guest record's staff-only notes, newest first. */
  notes: GuestNote[];
}

/** A staff edit of a guest's record; null clears email or phone. */
export type GuestProfileEdit = Partial<{
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
}>;

export type BookingAdditionalGuestPayload = Partial<
  Omit<
    BookingAdditionalGuest,
    "id" | "bookingId" | "position" | "createdAt" | "updatedAt" | "guestContactHidden"
  >
>;

export interface AirbnbChangeRequestState {
  provider: "airbnb";
  state:
    | "pending"
    | "queued"
    | "unknown"
    | "awaiting_confirmation"
    | "applied"
    | "declined"
    | "withdrawn"
    | "unavailable";
  allowedActions: Array<"accept" | "decline">;
  supportsUnverifiedMoney?: boolean;
  refreshAction: "accept" | "decline" | null;
  oldTotal: number | null;
  newTotal: number | null;
  priceDifference: number | null;
  currency: string | null;
  oldAdults: number | null;
  oldChildren: number | null;
  requestedAdults: number | null;
  requestedChildren: number | null;
}
export interface BookingChangeRequest {
  providerRequest?: AirbnbChangeRequestState;
  id: string;
  bookingId: string;
  status: "pending" | "approved" | "declined" | "cancelled";
  oldCheckIn: string;
  oldCheckOut: string;
  oldAddonIds: string[];
  oldAddonQuantities: Record<string, number>;
  oldAddonDates: Record<string, string[]>;
  oldTotal: number;
  requestedCheckIn: string;
  requestedCheckOut: string;
  requestedAddonIds: string[];
  requestedAddonQuantities: Record<string, number>;
  requestedAddonDates: Record<string, string[]>;
  requestedAddonNames: string[];
  newTotal: number;
  priceDifference: number;
  currency: string;
  declineReason: string | null;
  decidedAt: string | null;
  createdAt: string;
}

/** VAY-2360 part 3: extras a guest asked for after booking (amounts in minor units, for the whole stay). The
 * hotel accepts or declines; accepting doesn't change the booking's total, the hotel charges them at
 * check-in. */
export interface BookingExtrasRequest {
  id: string;
  status: "pending" | "accepted" | "declined" | "canceled" | "expired";
  items: Array<{
    addonId: string;
    name: string;
    pricingModel: "per_stay" | "per_night" | "per_guest" | "per_guest_night";
    unitMinor: string;
    amountMinor: string;
    currency: string;
    guests: number;
    nights: number;
  }>;
  totalMinor: string;
  currency: string;
  createdAt: string;
  decidedAt: string | null;
  note: string | null;
}

export interface CheckinStepResult {
  stepId: string;
  label: string;
  type: CheckinStepType;
  value: string | number | boolean | null;
  completedAt: string | null;
}

export interface CheckinPendingFlag {
  stepId: string;
  label: string;
}

export type CheckoutInspectionStatus = "ok" | "issue" | "neutral";

export interface CheckoutInspectionResult {
  stepId: string;
  label: string;
  status: CheckoutInspectionStatus;
  note: string | null;
  completedAt: string | null;
}

/** How staff took a payment at the desk; the API's PMS_DESK_SETTLEMENT_METHODS. */
export type DeskSettlementMethod = "cash" | "manual_card" | "bank_transfer" | "other";

export interface CheckoutCharge {
  id: string;
  bookingId: string;
  label: string;
  amount: number;
  originalAmount: number;
  status: "pending" | "paid" | "waived";
  createdAt: string;
  settledAt: string | null;
  waivedAt: string | null;
}

export interface CheckoutRecord {
  id: string;
  bookingId: string;
  completedAt: string;
  completedBy: string | null;
  inspectionResults: CheckoutInspectionResult[];
  chargesSettled: CheckoutCharge[];
  pendingFlags: CheckoutInspectionResult[];
  checkoutNotes: string | null;
}

export const bookingsService = {
  resendConfirmation: async (id: string, idempotencyKey: string) => {
    const endpoint = await reservationEndpoint(id, "/confirmation-email");
    const { jobId } = await pmsOperationsClient.post<{ jobId: string }>(
      endpoint,
      { idempotencyKey },
      pmsOperationsRequestOptions,
    );
    for (let attempt = 0; attempt < 150; attempt++) {
      const { status } = await pmsOperationsClient.get<{ status: string }>(
        `${endpoint}/${encodeURIComponent(jobId)}`,
        pmsOperationsRequestOptions,
      );
      if (status === "succeeded") return true;
      if (!["pending", "running"].includes(status)) return false;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    throw new Error("Email delivery is still processing. Retry to check the same request.");
  },
  list: async (params?: BookingListParams) => {
    return pmsOperationsBookingsReadService.list(params);
  },

  listAll: async (params?: Omit<BookingListParams, "limit" | "offset">) => {
    const limit = 500;
    let offset = 0;
    const bookings: Booking[] = [];

    while (true) {
      const page = await bookingsService.list({ ...params, limit, offset });
      bookings.push(...page.bookings);

      if (bookings.length >= page.total || page.bookings.length < limit) {
        return bookings;
      }

      offset += page.bookings.length;
    }
  },

  get: async (id: string) => {
    return pmsOperationsBookingsReadService.get(id);
  },

  correctPrimaryGuestNationality: async (id: string, countryCode: string) => {
    const response = await pmsOperationsClient.patch<PmsPrimaryGuestNationalityCommandResponse>(
      await reservationEndpoint(id, "/primary-guest/nationality"),
      { ...commandMetadata("pms.primary-guest.nationality.correct"), countryCode },
      pmsOperationsRequestOptions,
    );
    return {
      guestCountry: response.primaryGuest.countryCode ?? "",
      guestCountryRaw: response.primaryGuest.countryCodeRaw,
      guestCountryReviewRequired: response.primaryGuest.countryCodeReviewRequired,
    };
  },

  update: (
    _id: string,
    _data: Partial<{
      checkIn: string;
      checkOut: string;
      guestFirstName: string;
      guestLastName: string;
      guestEmail: string;
      guestPhone: string;
      guestCountry: string;
      guestGender: string;
      guestDateOfBirth: string | null;
      guestPassportNumber: string;
      adults: number;
      children: number;
      nightlyRate: number;
      addonIds: string[];
      addonQuantities: Record<string, number>;
      addonDates: Record<string, string[]>;
      specialRequests: string;
    }>,
  ) => unsupportedPmsNextStackFeature<Booking>("Booking detail updates"),

  updateStatus: (id: string, status: "confirmed" | "cancelled") =>
    status === "confirmed"
      ? bookingsService.acceptBooking(id)
      : unsupportedPmsNextStackFeature<Booking>("Booking cancellation"),

  completeCheckIn: async (
    id: string,
    pendingFlags: string[],
    stepResults: CheckinStepResult[] = [],
    pendingFlagDetails: CheckinPendingFlag[] = [],
  ) => {
    await pmsOperationsClient.post<PmsOperationsCommandResponse>(
      await reservationEndpoint(id, "/check-in"),
      {
        ...commandMetadata("pms.check-in"),
        pendingFlags,
        stepResults,
        pendingFlagDetails,
      },
      pmsOperationsRequestOptions,
    );
    return refreshBooking(id);
  },

  listCheckoutCharges: async (id: string) => {
    const response = await pmsOperationsClient.get<PmsCheckoutChargesResponse>(
      await reservationEndpoint(id, "/checkout-charges"),
      pmsOperationsRequestOptions,
    );
    return { charges: response.items.map((charge) => toCheckoutCharge(charge, id)) };
  },

  addCheckoutCharge: async (id: string, label: string, amount: number, currency: string) => {
    const response = await pmsOperationsClient.post<PmsCheckoutChargeCommandResponse>(
      await reservationEndpoint(id, "/checkout-charges"),
      {
        ...commandMetadata("pms.checkout-charge.create"),
        label,
        amountDecimal: amount.toFixed(2),
        currency,
      },
      pmsOperationsRequestOptions,
    );
    return toCheckoutCharge(response.charge, id);
  },

  markCheckoutChargePaid: async (id: string, chargeId: string) => {
    // VAY-2573: one key per charge, so a retry after a lost answer gets the first result back
    // instead of "invalid status transition" for a charge that is already paid.
    const commandId = `pms.checkout-charge.paid:${encodeURIComponent(chargeId)}:v1`;
    const response = await pmsOperationsClient.post<PmsCheckoutChargeCommandResponse>(
      await reservationEndpoint(id, `/checkout-charges/${encodeURIComponent(chargeId)}/paid`),
      { commandId, idempotencyKey: commandId },
      pmsOperationsRequestOptions,
    );
    return toCheckoutCharge(response.charge, id);
  },

  waiveCheckoutCharge: async (id: string, chargeId: string) => {
    const response = await pmsOperationsClient.post<PmsCheckoutChargeCommandResponse>(
      await reservationEndpoint(id, `/checkout-charges/${encodeURIComponent(chargeId)}/waive`),
      commandMetadata("pms.checkout-charge.waive"),
      pmsOperationsRequestOptions,
    );
    return toCheckoutCharge(response.charge, id);
  },

  getCheckoutRecord: (_id: string) =>
    unsupportedPmsNextStackFeature<CheckoutRecord | null>("Checkout record reads"),

  completeCheckOut: async (
    id: string,
    inspectionResults: CheckoutInspectionResult[],
    pendingFlags: CheckoutInspectionResult[],
    checkoutNotes?: string,
    fulfilledAddonSelectionIds: string[] = [],
  ) => {
    await pmsOperationsClient.post<PmsOperationsCommandResponse>(
      await reservationEndpoint(id, "/check-out"),
      {
        ...commandMetadata("pms.check-out"),
        inspectionResults,
        pendingFlags: pendingFlags.map((flag) => flag.stepId),
        chargesSettled: [],
        checkoutNotes,
        fulfilledAddonSelectionIds,
      },
      pmsOperationsRequestOptions,
    );
    return refreshBooking(id);
  },

  /** With a settlement method, records how the desk took the money (VAY-2374 D2); nothing is charged. */
  markPaid: async (id: string, settlementMethod?: DeskSettlementMethod) => {
    await pmsOperationsClient.post<PmsOperationsCommandResponse>(
      await reservationEndpoint(id, "/mark-paid"),
      {
        ...bookingLifecycleCommand("mark-paid", id),
        ...(settlementMethod && { settlementMethod }),
      },
      pmsOperationsRequestOptions,
    );
    return refreshBooking(id);
  },

  addArrivalCharge: (_id: string, _amount: number, _description?: string) =>
    unsupportedPmsNextStackFeature<Booking>("Arrival charges"),

  acceptBooking: async (id: string) => {
    await pmsOperationsClient.post<PmsOperationsCommandResponse>(
      await reservationEndpoint(id, "/accept"),
      bookingLifecycleCommand("accept", id),
      pmsOperationsRequestOptions,
    );
    return refreshBooking(id);
  },

  rejectBooking: (_id: string, _reason?: string) =>
    unsupportedPmsNextStackFeature<Booking>("Booking rejection"),

  assignRoom: async (id: string, roomId: string) => {
    await pmsOperationsClient.patch<PmsOperationsCommandResponse>(
      await reservationEndpoint(id, "/assignments"),
      { ...commandMetadata("pms.assignment.assign"), action: "assign", roomId },
      pmsOperationsRequestOptions,
    );
    return refreshBooking(id);
  },

  moveRoom: async (
    id: string,
    roomId: string,
    sourceAssignmentSelector?: AssignmentSelector,
    ratePolicy: "preserve" | "target_base" = "preserve",
    /** The published Flexible offer the move dialog quoted; the server prices exactly it. */
    targetRatePlanId?: string,
  ) => {
    const booking = await refreshBooking(id);
    const sourceAssignment = findAssignedRoom(booking.assignedRooms, sourceAssignmentSelector);
    if (sourceAssignmentSelector && !sourceAssignment) {
      return unsupportedPmsNextStackFeature<Booking>(
        "Multi-room moves without assignment identity",
      );
    }

    await pmsOperationsClient.patch<PmsOperationsCommandResponse>(
      await reservationEndpoint(id, "/assignments"),
      {
        ...commandMetadata("pms.assignment.move"),
        action: "move",
        roomId,
        ...(sourceAssignment
          ? sourceAssignment.assignmentId
            ? { assignmentId: sourceAssignment.assignmentId }
            : { position: sourceAssignment.position + 1 }
          : {}),
        ...(ratePolicy === "target_base" ? { ratePolicy } : {}),
        ...(ratePolicy === "target_base" && targetRatePlanId ? { targetRatePlanId } : {}),
      },
      pmsOperationsRequestOptions,
    );
    return refreshBooking(id);
  },

  swapRoom: (_id: string, _partnerBookingId: string, _partnerDestinationRoomId?: string) =>
    unsupportedPmsNextStackFeature<Booking>("Room swaps"),

  unassignRoom: async (id: string, sourceAssignmentSelector?: AssignmentSelector) => {
    const booking = await refreshBooking(id);
    const sourceAssignment = findAssignedRoom(booking.assignedRooms, sourceAssignmentSelector);
    if (sourceAssignmentSelector && !sourceAssignment) {
      return unsupportedPmsNextStackFeature<Booking>(
        "Multi-room unassign without assignment identity",
      );
    }
    await pmsOperationsClient.patch<PmsOperationsCommandResponse>(
      await reservationEndpoint(id, "/assignments"),
      {
        ...commandMetadata("pms.assignment.unassign"),
        action: "unassign",
        roomId: null,
        ...(sourceAssignment
          ? sourceAssignment.assignmentId
            ? { assignmentId: sourceAssignment.assignmentId }
            : { position: sourceAssignment.position + 1 }
          : {}),
      },
      pmsOperationsRequestOptions,
    );
    return refreshBooking(id);
  },

  getPaymentSettings: async () => {
    const propertyId = await resolveSelectedPmsPropertyId("loading payment settings");
    return pmsOperationsClient.get<PaymentSettingsResponse>(
      propertyEndpoint(propertyId, "payment-settings"),
      pmsOperationsRequestOptions,
    );
  },

  updatePaymentSettings: (_data: Partial<PaymentSettings>) =>
    unsupportedPmsNextStackFeature("Payment settings updates"),

  updateCancellationPolicy: (_data: Partial<CancellationPolicy>) =>
    unsupportedPmsNextStackFeature("Cancellation policy updates"),

  createStripeAccount: (_email: string, _country: string) =>
    unsupportedPmsNextStackFeature<{ accountId: string }>("Stripe account creation"),

  getStripeOnboardingLink: () =>
    unsupportedPmsNextStackFeature<{ url: string }>("Stripe onboarding links"),

  // Guest-initiated booking change requests (VAY-379)
  getChangeRequest: async (id: string) =>
    normalizeBookingChangeRequest(
      await pmsOperationsClient.get<BookingChangeRequestApi | null>(
        await bookingChangeRequestEndpoint(id),
        pmsOperationsRequestOptions,
      ),
    ),

  approveChangeRequest: async (id: string, changeRequestId: string) => {
    const command = bookingChangeDecisionCommand("accept", id, changeRequestId);
    const response = await pmsOperationsClient.post<BookingChangeRequestApi>(
      await bookingChangeDecisionEndpoint(id, changeRequestId, "accept"),
      command,
      {
        ...pmsOperationsRequestOptions,
        headers: {
          ...(pmsOperationsRequestOptions.headers as Record<string, string>),
          "Idempotency-Key": command.idempotencyKey,
        },
      },
    );
    return normalizeBookingChangeRequest(response)!;
  },

  declineChangeRequest: async (id: string, changeRequestId: string, reason?: string) => {
    const command = bookingChangeDecisionCommand("decline", id, changeRequestId);
    const response = await pmsOperationsClient.post<BookingChangeRequestApi>(
      await bookingChangeDecisionEndpoint(id, changeRequestId, "decline"),
      { ...command, reason },
      {
        ...pmsOperationsRequestOptions,
        headers: {
          ...(pmsOperationsRequestOptions.headers as Record<string, string>),
          "Idempotency-Key": command.idempotencyKey,
        },
      },
    );
    return normalizeBookingChangeRequest(response)!;
  },

  // VAY-2360 part 3: every extras request a guest made after booking, newest first.
  getExtrasRequests: async (id: string): Promise<BookingExtrasRequest[]> => {
    const response = await pmsOperationsClient.get<{ items?: BookingExtrasRequest[] } | null>(
      await bookingExtrasRequestEndpoint(id),
      pmsOperationsRequestOptions,
    );
    return Array.isArray(response?.items) ? response.items : [];
  },

  decideExtrasRequest: async (
    id: string,
    requestId: string,
    decision: "accept" | "decline",
    reason?: string,
  ): Promise<BookingExtrasRequest> => {
    const key = `booking.extras:${decision}:${encodeURIComponent(id)}:${encodeURIComponent(requestId)}`;
    return pmsOperationsClient.post<BookingExtrasRequest>(
      await bookingExtrasRequestEndpoint(id, `/${encodeURIComponent(requestId)}/${decision}`),
      decision === "decline" ? { reason } : {},
      {
        ...pmsOperationsRequestOptions,
        headers: {
          ...(pmsOperationsRequestOptions.headers as Record<string, string>),
          "Idempotency-Key": key,
        },
      },
    );
  },

  // VAY-495 booking detail — internal notes, additional guests, cancel-with-reason.
  listNotes: async (id: string) => {
    const response = await pmsOperationsClient.get<PmsPrivateNotesResponse>(
      await reservationEndpoint(id, "/notes"),
      pmsOperationsRequestOptions,
    );
    return { notes: response.items.map((note) => toBookingNote(note, id)) };
  },

  createNote: async (id: string, body: string, _source?: BookingNote["source"]) => {
    const response = await pmsOperationsClient.post<{ note: PmsPrivateNote }>(
      await reservationEndpoint(id, "/notes"),
      { ...commandMetadata("pms.note.create"), body },
      pmsOperationsRequestOptions,
    );
    return toBookingNote(response.note, id);
  },

  updateNote: async (id: string, noteId: string, body: string) => {
    const response = await pmsOperationsClient.patch<{ note: PmsPrivateNote }>(
      await reservationEndpoint(id, `/notes/${encodeURIComponent(noteId)}`),
      { ...commandMetadata("pms.note.update"), body },
      pmsOperationsRequestOptions,
    );
    return toBookingNote(response.note, id);
  },

  deleteNote: async (id: string, noteId: string) => {
    await pmsOperationsClient.delete<void>(await reservationEndpoint(id, `/notes/${noteId}`), {
      ...pmsOperationsRequestOptions,
      body: JSON.stringify(commandMetadata("pms.note.delete")),
    });
  },

  listAdditionalGuests: async (id: string) => {
    const response = await pmsOperationsClient.get<PmsAdditionalGuestsResponse>(
      await reservationEndpoint(id, "/additional-guests"),
      pmsOperationsRequestOptions,
    );
    return { guests: response.items.map(toAdditionalGuest) };
  },

  listGuestRegistrations: async (id: string) =>
    pmsOperationsClient.get<GuestRegistrationsResponse>(
      await reservationEndpoint(id, "/guest-registrations"),
      pmsOperationsRequestOptions,
    ),

  /** Saves the whole registration; null clears a field. */
  saveGuestRegistration: async (id: string, guestId: string, fields: GuestRegistrationFields) =>
    pmsOperationsClient.put<GuestRegistration>(
      await reservationEndpoint(id, `/guest-registrations/${encodeURIComponent(guestId)}`),
      fields,
      pmsOperationsRequestOptions,
    ),

  /** The reservation's guests, booker first (VAY-2420). */
  listGuestProfiles: async (id: string) =>
    (
      await pmsOperationsClient.get<{ guests: ReservationGuestProfile[] }>(
        await reservationEndpoint(id, "/guest-profiles"),
        pmsOperationsRequestOptions,
      )
    ).guests,

  /** Edits the guest's record from this booking: send only what staff changed. This booking and
   * the guest's upcoming ones show the new values. */
  editGuestProfile: async (
    guest: { bookingGuestId: string; guestProfileId: string },
    edit: GuestProfileEdit,
  ) => {
    const propertyId = await resolveSelectedPmsPropertyId("editing a guest");
    await pmsOperationsClient.patch<unknown>(
      propertyEndpoint(propertyId, `guests/${encodeURIComponent(guest.guestProfileId)}`),
      { bookingGuestId: guest.bookingGuestId, ...edit },
      pmsOperationsRequestOptions,
    );
  },

  listAvailableAddons: (_id: string) =>
    unsupportedPmsNextStackFeature<BookingAddon[]>("Booking add-ons"),

  createAdditionalGuest: async (id: string, data: BookingAdditionalGuestPayload) => {
    const response = await pmsOperationsClient.post<{ additionalGuest: PmsBookingGuestPii }>(
      await reservationEndpoint(id, "/additional-guests"),
      {
        ...commandMetadata("pms.additional-guest.create"),
        guest: toPmsAdditionalGuestPayload(data, { requireNames: true }),
      },
      pmsOperationsRequestOptions,
    );
    return toAdditionalGuest(response.additionalGuest, 0);
  },

  updateAdditionalGuest: async (
    id: string,
    guestId: string,
    data: BookingAdditionalGuestPayload,
  ) => {
    const response = await pmsOperationsClient.patch<{ additionalGuest: PmsBookingGuestPii }>(
      await reservationEndpoint(id, `/additional-guests/${encodeURIComponent(guestId)}`),
      {
        ...commandMetadata("pms.additional-guest.update"),
        guest: toPmsAdditionalGuestPayload(data),
      },
      pmsOperationsRequestOptions,
    );
    return toAdditionalGuest(response.additionalGuest, 0);
  },

  deleteAdditionalGuest: async (id: string, guestId: string) => {
    await pmsOperationsClient.delete<void>(
      await reservationEndpoint(id, `/additional-guests/${encodeURIComponent(guestId)}`),
      {
        ...pmsOperationsRequestOptions,
        body: JSON.stringify(commandMetadata("pms.additional-guest.delete")),
      },
    );
  },

  previewHostAction: async (id: string, request: HostBookingActionRequest) =>
    pmsOperationsClient.post<HostBookingActionPreview>(
      await reservationEndpoint(id, "/host-actions/preview"),
      request,
      pmsOperationsRequestOptions,
    ),
  applyHostAction: async (id: string, previewId: string, idempotencyKey: string) =>
    pmsOperationsClient.post<{ bookingId: string; lifecycleStatus: string }>(
      await reservationEndpoint(id, "/host-actions/apply"),
      { previewId, idempotencyKey },
      pmsOperationsRequestOptions,
    ),
  /** Asks Stripe again for a failed card refund, same amount (VAY-2205). */
  retryCardRefund: async (id: string, idempotencyKey: string) =>
    pmsOperationsClient.post<{ status: "succeeded" | "pending" | "failed" | "busy" }>(
      await reservationEndpoint(id, "/host-actions/card-refund-retry"),
      { idempotencyKey },
      pmsOperationsRequestOptions,
    ),

  cancelWithReason: async (id: string, reason: string, guestMessage?: string) => {
    await pmsOperationsClient.post<PmsOperationsCommandResponse>(
      await reservationEndpoint(id, "/cancel"),
      {
        ...commandMetadata("pms.cancel"),
        reason,
        guestMessage,
        accountingDate: null,
        retainedCharges: [],
      },
      pmsOperationsRequestOptions,
    );
  },

  getNoShowReport: async (id: string) =>
    pmsOperationsClient.get<NoShowReport>(
      await reservationEndpoint(id, "/no-show-report"),
      pmsOperationsRequestOptions,
    ),
  reportNoShow: async (id: string, waivedFees: boolean, retry: boolean) =>
    pmsOperationsClient.post<NoShowReport>(
      await reservationEndpoint(id, "/no-show-report"),
      { waivedFees, retry },
      pmsOperationsRequestOptions,
    ),

  markNoShow: async (id: string) => {
    await pmsOperationsClient.post<PmsOperationsCommandResponse>(
      await reservationEndpoint(id, "/no-show"),
      commandMetadata("pms.no-show"),
      pmsOperationsRequestOptions,
    );
    return refreshBooking(id);
  },
};

const pmsOperationsBookingsReadService = {
  list: async (params?: BookingListParams): Promise<BookingListResponse> => {
    const propertyId = await resolveSelectedPmsPropertyId("loading bookings");
    const query = buildPmsReservationsQuery(params);
    const [reservations, roomTypesById] = await Promise.all([
      pmsOperationsClient.get<PmsOperationsReservationListResponse>(
        `${propertyEndpoint(propertyId, "reservations")}${query}`,
        pmsOperationsRequestOptions,
      ),
      readRoomTypesById(propertyId),
    ]);
    return {
      bookings: reservations.items.map((reservation) => toBooking(reservation, roomTypesById)),
      total: reservations.pagination.total,
      limit: reservations.pagination.limit,
      offset: reservations.pagination.offset,
    };
  },

  get: async (id: string): Promise<Booking> => {
    const propertyId = await resolveSelectedPmsPropertyId("loading booking details");
    const [reservation, roomTypesById] = await Promise.all([
      pmsOperationsClient.get<PmsOperationsReservationDetailResponse>(
        propertyEndpoint(propertyId, `reservations/${encodeURIComponent(id)}`),
        pmsOperationsRequestOptions,
      ),
      readRoomTypesById(propertyId),
    ]);
    return toBooking(reservation.item, roomTypesById);
  },
};

/** Room types name the booked rooms. A role without Rooms & rates (pms.rooms_rates.read) still
 * gets its bookings, named after the booked offer where the reservation has one (VAY-2168). */
async function readRoomTypesById(propertyId: string): Promise<Map<string, PmsOperationsRoomType>> {
  try {
    const roomTypes = await pmsOperationsClient.get<
      PmsOperationsListResponse<PmsOperationsRoomType>
    >(propertyEndpoint(propertyId, "room-types"), pmsOperationsRequestOptions);
    return new Map(roomTypes.items.map((roomType) => [roomType.roomTypeId, roomType]));
  } catch (error) {
    if (error instanceof ApiErrorResponse && error.status === 403) return new Map();
    throw error;
  }
}

// The status tabs use the display statuses from toBookingStatus; the API filters on stored ones.
const STORED_RESERVATION_STATUSES: Record<string, string> = {
  pending: "pending_payment",
  cancelled: "canceled",
};

function buildPmsReservationsQuery(params?: BookingListParams): string {
  const query = new URLSearchParams();
  const status = params?.status;
  appendQueryParam(query, "status", status && (STORED_RESERVATION_STATUSES[status] ?? status));
  appendQueryParam(query, "search", params?.search);
  appendQueryParam(query, "limit", params?.limit);
  appendQueryParam(query, "offset", params?.offset);
  const serialized = query.toString();
  return serialized ? `?${serialized}` : "";
}

function appendQueryParam(
  query: URLSearchParams,
  key: string,
  value: string | number | undefined,
): void {
  if (value === undefined || value === "") return;
  query.set(key, String(value));
}

function toCancellationTerms(
  booked: PmsOperationalReservation["assignments"][number]["bookedCancellation"],
): BookingCancellationTerms | null {
  if (booked?.kind === "non_refundable") return { kind: "non_refundable" };
  if (booked?.kind !== "flexible") return null;
  const { terms } = booked;
  // Partial-refund terms refund by notice period, as the booking engine shows them to guests.
  const tiers =
    terms.flexibleCancellationType !== "partial_refund"
      ? null
      : (
          terms.partialRefundTiers ?? [
            {
              minDaysBeforeCheckIn: terms.partialRefundCancelWindowDays ?? NaN,
              refundPercent: terms.partialRefundAmountPercent ?? NaN,
            },
          ]
        ).filter(
          (tier) =>
            Number.isInteger(tier.minDaysBeforeCheckIn) && Number.isFinite(tier.refundPercent),
        );
  return {
    kind: "flexible",
    freeCancellationDays: terms.freeCancellationDeadlineDays,
    refundTiers: tiers?.length
      ? [...tiers].sort((a, b) => b.minDaysBeforeCheckIn - a.minDaysBeforeCheckIn)
      : null,
  };
}

function toBookingStays(
  reservation: PmsOperationalReservation,
  roomTypesById: Map<string, PmsOperationsRoomType>,
): BookingStay[] {
  return !reservation.assignments.length && reservation.roomLines?.length
    ? reservation.roomLines
        .flatMap((line) =>
          line.guests.map((guest) => ({
            roomName: line.roomName,
            ratePlanName:
              typeof line.rateSummary["name"] === "string" ? line.rateSummary["name"] : null,
            roomNumber: null,
            checkIn: reservation.stay.checkIn,
            checkOut: reservation.stay.checkOut,
            adults: guest.adults,
            children: guest.children,
            nightly: [],
          })),
        )
        .map((stay, position) => ({ ...stay, position }))
    : reservation.assignments.map((assignment) => {
        const assignmentRoomType = roomTypesById.get(assignment.roomTypeId);
        const ratePlan = assignmentRoomType?.ratePlans?.find(
          (plan) => plan.ratePlanId === (assignment.ratePlanId ?? assignment.pricingOfferId),
        );
        return {
          position: Math.max(assignment.position - 1, 0),
          roomName: assignmentRoomType?.name ?? "",
          ratePlanName: ratePlan?.name ?? null,
          customRate:
            reservation.source === "manual" && !assignment.ratePlanId && !assignment.pricingOfferId,
          cancellation: toCancellationTerms(assignment.bookedCancellation),
          roomNumber: assignment.roomNumber,
          checkIn: assignment.stay?.checkIn ?? null,
          checkOut: assignment.stay?.checkOut ?? null,
          adults: assignment.stay?.adults ?? null,
          children: assignment.stay?.children ?? null,
          childAgesAtCheckIn: assignment.childAgesAtCheckIn ?? null,
          nightly: (assignment.nightly ?? []).map((night) => ({
            appliedAmount: night.applied ? moneyAmount(night.applied) : null,
            currency: night.applied?.currency ?? null,
            evidenceQuality: night.evidenceQuality,
          })),
        };
      });
}

/** VAY-2320: a booking with rooms of several types names each type with its count
 * ("1 × Deluxe Double + 2 × Garden Double"), in room order; null for one type. Rooms an OTA
 * change removed stay above the booking's room count and aren't counted. */
function assignedRoomSummary(
  reservation: PmsOperationalReservation,
  roomTypesById: Map<string, PmsOperationsRoomType>,
): string | null {
  const counts = new Map<string, number>();
  for (const assignment of reservation.assignments)
    if (reservation.roomCount == null || assignment.position <= reservation.roomCount)
      counts.set(assignment.roomTypeId, (counts.get(assignment.roomTypeId) ?? 0) + 1);
  if (counts.size < 2) return null;
  return Array.from(counts)
    .map(([roomTypeId, count]) => `${count} × ${roomTypesById.get(roomTypeId)?.name || "—"}`)
    .join(" + ");
}

/** VAY-2320: one assigned room's own room type name; the booking's name when it isn't known. */
export function assignedRoomName(booking: Booking, room: { position: number }): string {
  return (
    booking.stays.find((stay) => stay.position === room.position)?.roomName || booking.roomName
  );
}

function toBooking(
  reservation: PmsOperationalReservation,
  roomTypesById: Map<string, PmsOperationsRoomType>,
): Booking {
  const primaryAssignment = reservation.assignments[0] ?? null;
  const roomTypeId = primaryAssignment?.roomTypeId ?? reservation.bookedOffer?.roomTypeId ?? "";
  const roomType = roomTypesById.get(roomTypeId);
  const numberOfRooms = Math.max(reservation.roomCount ?? reservation.assignments.length, 1);
  const nights = daysBetweenDateOnly(reservation.stay.checkIn, reservation.stay.checkOut);
  const baseRate = moneyAmount(roomType?.baseRate);
  const totalAmount = reservation.pricing
    ? moneyAmount(reservation.pricing.totalAmount)
    : baseRate * Math.max(nights, 1) * numberOfRooms;
  const stays = toBookingStays(reservation, roomTypesById);
  // Room charges come from the recorded nightly prices, never the room type's legacy base rate:
  // rooms priced in the pricing editor keep that at 0 (VAY-2089).
  const recordedNights = stays.flatMap((stay) => stay.nightly.map((night) => night.appliedAmount));
  const status = toBookingStatus(reservation.status);
  // Only a price for every night of every room adds up to the room charges. Cancellations and
  // no-shows add reversal entries that net each night to 0, so those keep the booked total.
  const recordedRoomCharges =
    !["cancelled", "declined", "expired", "no_show"].includes(status) &&
    stays.length === numberOfRooms &&
    stays.every(
      (stay) =>
        stay.checkIn !== null &&
        stay.checkOut !== null &&
        stay.nightly.length === daysBetweenDateOnly(stay.checkIn, stay.checkOut),
    ) &&
    recordedNights.length > 0 &&
    recordedNights.every((amount) => amount !== null)
      ? recordedNights.reduce<number>((sum, amount) => sum + (amount ?? 0), 0)
      : null;
  const nightlyRate =
    recordedRoomCharges === null
      ? totalAmount / Math.max(nights, 1) / numberOfRooms
      : recordedRoomCharges / recordedNights.length;
  const [guestFirstName, guestLastName] = splitGuestName(reservation.primaryGuest.displayName);
  const addOns = reservation.addOns ?? [];
  // VAY-2391: a per-night extra is one line per night; the booking lists it once, with its days.
  // Its nights carry the same quantity; lines that differ (older bookings) add up.
  const addonGroups = new Map<string, { name: string; quantities: number[]; dates: Set<string> }>();
  for (const { addonId, name, quantity, serviceDates = [] } of addOns) {
    const group = addonGroups.get(addonId);
    if (group) {
      group.quantities.push(quantity);
      serviceDates.forEach((date) => group.dates.add(date));
    } else addonGroups.set(addonId, { name, quantities: [quantity], dates: new Set(serviceDates) });
  }
  const addonGroupList = Array.from(addonGroups, ([addonId, { name, quantities, dates }]) => ({
    addonId,
    name,
    dates,
    quantity: bookedQuantity(quantities),
  }));
  // prettier-ignore
  const capacities = reservation.assignments.map((assignment) => maxOccupancy(roomTypesById.get(assignment.roomTypeId)));
  const knownCapacity = capacities.reduce((sum, capacity) => sum + capacity, 0);
  const roomTypeCapacity = maxOccupancy(roomType);
  // prettier-ignore
  const totalRoomCapacity = (numberOfRooms === 1 && roomTypeCapacity > 0) || (capacities.length === numberOfRooms && capacities.every(Boolean)) ? knownCapacity || roomTypeCapacity : Math.max(knownCapacity || roomTypeCapacity, reservation.stay.adults + reservation.stay.children);

  return {
    id: reservation.guestBookingId,
    bookingReference: reservation.bookingReference,
    roomTypeId,
    mealDescription: reservation.mealDescription,
    // The PMS rooms' types once it has them (a room can move to another type), as the stays.
    roomName:
      assignedRoomSummary(reservation, roomTypesById) ||
      (!reservation.assignments.length && reservation.roomLines?.length
        ? reservation.roomLines.map((line) => `${line.roomCount} × ${line.roomName}`).join(" + ")
        : roomType?.name || reservation.bookedOffer?.roomName || ""),
    roomMaxOccupancy: maxOccupancy(roomType),
    totalRoomCapacity,
    guestFirstName,
    guestLastName,
    guestEmail: reservation.primaryGuest.email ?? "",
    guestPhone: reservation.primaryGuest.phone ?? "",
    guestCountry: reservation.primaryGuest.countryCode ?? "",
    guestCountryRaw: reservation.primaryGuest.countryCodeRaw ?? null,
    guestCountryReviewRequired: reservation.primaryGuest.countryCodeReviewRequired === true,
    guestGender: "",
    guestDateOfBirth: null,
    guestPassportNumber: "",
    specialRequests: reservation.primaryGuest.specialRequests ?? "",
    checkIn: reservation.stay.checkIn,
    checkOut: reservation.stay.checkOut,
    nights,
    adults: reservation.stay.adults,
    children: reservation.stay.children,
    nightlyRate,
    recordedRoomCharges,
    nightlyRateVaries: recordedRoomCharges !== null && new Set(recordedNights).size > 1,
    numberOfRooms,
    totalAmount,
    amountStatus: reservation.pricing?.amountStatus,
    depositRequired: false,
    depositPercentage: null,
    depositAmount: 0,
    balanceAmount: reservation.pricing
      ? moneyAmount(reservation.pricing.balanceAmount)
      : totalAmount,
    currency: reservation.pricing?.totalAmount.currency ?? roomType?.baseRate.currency ?? "EUR",
    status,
    roomId: primaryAssignment?.roomId ?? null,
    roomNumber: primaryAssignment?.roomNumber ?? null,
    assignedRooms: reservation.assignments.map((assignment) => ({
      assignmentId: assignment.assignmentId ?? null,
      roomId: assignment.roomId,
      roomNumber: assignment.roomNumber,
      position: Math.max(assignment.position - 1, 0),
      roomTypeId: assignment.roomTypeId,
    })),
    stays,
    channel:
      reservation.source === "manual"
        ? "manual"
        : (primaryAssignment?.channel ?? reservationSource(reservation.source)),
    paymentMethod: reservation.payment?.method ?? null,
    expectedPaymentMethod: reservation.payment?.expectedMethod ?? "unknown",
    paymentStatus: reservation.payment?.status ?? null,
    paymentBreakdown: toPaymentBreakdown(reservation.payment?.breakdown),
    checkInPendingFlags: reservation.checkin.pendingFlags,
    checkedInAt: reservation.checkin.completedAt,
    checkedOutAt: reservation.checkout.completedAt,
    hostResponseDeadline: reservation.hostResponseDeadlineAt ?? null,
    awaitingPaymentConfirmation: reservation.awaitingHotelPaymentConfirmation === true,
    ...(reservation.conciergeOffer && { conciergeOffer: reservation.conciergeOffer }),
    ...(reservation.madeByAi?.length ? { madeByAi: reservation.madeByAi } : {}),
    cancellationOutcome: reservation.cancellationOutcome ?? null,
    cardRefund: reservation.cardRefund ?? null,
    bookedAt: reservation.bookedAt ?? null,
    platformFeeAmount: null,
    propertyPayoutAmount: null,
    addonIds: addonGroupList.map(({ addonId }) => addonId),
    addonNames: addonGroupList.map(({ name }) => name),
    addonTotal: 0,
    addonQuantities: Object.fromEntries(
      addonGroupList.map(({ addonId, quantity }) => [addonId, quantity]),
    ),
    addonDates: Object.fromEntries(
      addonGroupList.map(({ addonId, dates }) => [addonId, Array.from(dates).sort()]),
    ),
    addonSelections: toAddonSelections(addOns),
    estimatedArrivalTime: null,
    numberOfGuests: reservation.stay.adults + reservation.stay.children,
    guestWithdrawn: false,
    createdAt: `${reservation.stay.checkIn}T00:00:00.000Z`,
    updatedAt: `${reservation.stay.checkIn}T00:00:00.000Z`,
  };
}

/** Lines of one extra with equal quantities are its nights and count once; lines that differ (older
 * bookings) add up (VAY-2391). */
function bookedQuantity(quantities: number[]): number {
  return quantities.every((quantity) => quantity === quantities[0])
    ? quantities[0]!
    : quantities.reduce((sum, quantity) => sum + quantity, 0);
}

function toAddonSelections(addOns: NonNullable<PmsOperationalReservation["addOns"]>) {
  type Extra = {
    selectionIds: string[];
    addonId: string;
    name: string;
    quantities: number[];
    dates: string[];
  };
  // An older booking's one add-on line can hold several extras: one entry, fulfilled at once.
  const selections = new Map<string, Extra>();
  for (const addOn of addOns) {
    if (!addOn.selectionId) continue;
    const current = selections.get(addOn.selectionId);
    selections.set(addOn.selectionId, {
      selectionIds: [addOn.selectionId],
      addonId: current?.addonId ?? addOn.addonId,
      name: current ? `${current.name}, ${addOn.name}` : addOn.name,
      quantities: [(current?.quantities[0] ?? 0) + addOn.quantity],
      dates: [...(current?.dates ?? []), ...(addOn.serviceDates ?? [])],
    });
  }
  // VAY-2409: a per-night extra is one line per night; check-in and check-out list it once, with
  // its days, and fulfil all its nights together.
  const extras = new Map<string, Extra>();
  selections.forEach((selection) => {
    const key = JSON.stringify([selection.addonId, selection.name]);
    const extra = extras.get(key);
    if (!extra) extras.set(key, selection);
    else {
      extra.selectionIds.push(...selection.selectionIds);
      extra.quantities.push(...selection.quantities);
      extra.dates.push(...selection.dates);
    }
  });
  return Array.from(extras.values(), ({ quantities, dates, ...extra }) => ({
    ...extra,
    quantity: bookedQuantity(quantities),
    dates: Array.from(new Set(dates)).sort(),
  }));
}

function toPaymentBreakdown(
  breakdown: NonNullable<PmsOperationalReservation["payment"]>["breakdown"],
): Booking["paymentBreakdown"] {
  if (!breakdown) return null;
  const currency = breakdown.grossAmount.currency;
  if (
    !currency ||
    [breakdown.stripeFee, breakdown.vayadaCommission, breakdown.netPayout].some(
      (amount) => amount.currency !== currency,
    )
  ) {
    return null;
  }
  return {
    grossAmount: moneyAmount(breakdown.grossAmount),
    stripeFee: moneyAmount(breakdown.stripeFee),
    vayadaCommission: moneyAmount(breakdown.vayadaCommission),
    netPayout: moneyAmount(breakdown.netPayout),
    currency,
  };
}

function toPmsAdditionalGuestPayload(
  data: BookingAdditionalGuestPayload,
  options: { requireNames?: boolean } = {},
): Record<string, string | null> {
  if ("roomPosition" in data) {
    throw new Error("Additional guest room assignment is not available on PMS next-stack yet.");
  }

  const payload: Record<string, string | null> = {};
  if (data.firstName !== undefined) payload.firstName = data.firstName;
  if (data.lastName !== undefined) payload.lastName = data.lastName;
  if (data.email !== undefined) payload.email = data.email || null;
  if (data.phone !== undefined) payload.phone = data.phone || null;
  if (data.nationality !== undefined) payload.countryCode = data.nationality || null;
  if (options.requireNames && (!payload.firstName || !payload.lastName)) {
    throw new Error("Additional guest creation requires first and last name on PMS next-stack.");
  }
  if (!options.requireNames && Object.keys(payload).length === 0) {
    throw new Error("Additional guest updates require a supported guest field.");
  }

  return payload;
}

function splitGuestName(displayName: string): [string, string] {
  const parts = displayName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return ["", ""];
  const [firstName, ...rest] = parts;
  return [firstName, rest.join(" ")];
}

function daysBetweenDateOnly(from: string, to: string): number {
  const start = Date.parse(`${from}T00:00:00.000Z`);
  const end = Date.parse(`${to}T00:00:00.000Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 1;
  return Math.max(1, Math.round((end - start) / 86_400_000));
}

function moneyAmount(money: PmsOperationsMoney | undefined): number {
  const amount = Number.parseFloat(money?.amountDecimal ?? "0");
  return Number.isFinite(amount) ? amount : 0;
}

function maxOccupancy(roomType: PmsOperationsRoomType | undefined): number {
  if (!roomType) return 0;
  const total = roomType.occupancyLimits.total;
  if (typeof total === "number") return total;
  return Object.values(roomType.occupancyLimits).reduce((sum, value) => sum + value, 0);
}

function reservationSource(source: PmsOperationalReservation["source"]): string {
  return source === "direct_booking" ? "direct" : source;
}

function toBookingStatus(status: string): Booking["status"] {
  switch (status) {
    case "pending":
    case "pending_payment":
      return "pending";
    case "confirmed":
    case "checked_in":
    case "in_house":
    case "checked_out":
    case "declined":
    case "expired":
    case "no_show":
      return status;
    case "canceled":
    case "cancelled":
      return "cancelled";
    default:
      return "confirmed";
  }
}

export type HostBookingActionRequest = {
  action: "edit_dates" | "reject" | "cancel";
  reason: string;
  guestMessage?: string;
  checkIn?: string;
  checkOut?: string;
  /** Cancel only: "guest_request" applies the booked terms; "property" cancels with no fee. */
  cancellationKind?: "property" | "guest_request";
};
export type HostBookingActionPreview = {
  previewId: string;
  expiresAt: string;
  impact: {
    checkIn: string;
    checkOut: string;
    totalAmount: string;
    newTotalAmount: string;
    currency: string;
    inventory: "release" | "replace";
    payment: "no_payment_received" | "authorization_void" | "card_refund";
    /** A paid card stay's cancel (VAY-2205): paid and refunded to the card, in minor units. */
    cardRefund?: { paidMinor: string; refundMinor: string; currency: string };
    cancellationOutcome?: BookingCancellationOutcome;
    cancellationPolicy: {
      type: "non_refundable" | "flexible" | "mixed_room";
      lines?: {
        roomTypeId: string;
        roomName: string;
        roomCount: number;
        type: "non_refundable" | "flexible";
        previousDeadline: string | null;
        newDeadline: string | null;
        timezone: string;
      }[];
      previousDeadline: string | null;
      newDeadline: string | null;
      timezone: string;
    } | null;
  };
};
