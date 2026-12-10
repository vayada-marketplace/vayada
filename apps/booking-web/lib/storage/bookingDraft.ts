import { BookedRoom, Booking, RoomSelection } from "@/lib/types";

/**
 * Centralizes the sessionStorage keys the checkout flow uses, so we read and
 * write the same shape from every page and any future migration (e.g. to a
 * BookingDraftContext keyed by a URL ?draft= token, which would also let
 * deep-link reloads survive a browser restart) only has to touch this module.
 */

export interface GuestDetailsDraft {
  roomSelection?: RoomSelection;
  selectionId?: string;
  roomTypeId: string;
  guestFirstName: string;
  guestLastName: string;
  guestEmail: string;
  guestPhone: string;
  guestCountry?: string;
  specialRequests?: string;
  estimatedArrivalTime?: string;
  numberOfGuests?: number;
  addonIds?: string[];
  addonQuantities?: Record<string, number>;
  addonPackageQuantities?: Record<string, number>;
  /** Per-day addon date selections — ISO strings keyed by addon id. */
  addonDates?: Record<string, string[]>;
}

export type BookingConfirmationSource = Partial<Omit<Booking, "status">> & {
  guestBookingId?: string;
  roomCount?: number;
  status?: Booking["status"] | "pending_payment" | "canceled";
};

export interface BookingConfirmationContext extends Partial<Booking> {
  paymentMethod?: string | null;
}

const GUEST_KEY = "guestDetails";
const LAST_BOOKING_KEY = "lastBooking";
const CHECKOUT_ATTEMPT_KEY = "bookingCheckoutAttempt";

function safeGet(key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string): void {
  if (typeof window === "undefined") return;
  try {
    sessionStorage.setItem(key, value);
  } catch {}
}

/** The guest's details after a booking, which ends its checkout attempts. VAY-2462: on an agency's
 * address, where one tab books several stays, only `slug`'s attempts end (an uncertain attempt for
 * another stay keeps its key, so its retry is still the same request). */
export function saveGuestDetails(draft: GuestDetailsDraft, slug?: string): void {
  safeSet(GUEST_KEY, JSON.stringify(draft));
  if (slug === undefined) {
    safeSet(CHECKOUT_ATTEMPT_KEY, JSON.stringify({ keys: {} }));
    return;
  }
  // Every attempt's identity starts with its hotel: `["<slug>", …]`.
  const own = `:${JSON.stringify([slug]).slice(0, -1)},`;
  const { keys } = checkoutAttemptState();
  safeSet(
    CHECKOUT_ATTEMPT_KEY,
    JSON.stringify({
      keys: Object.fromEntries(Object.entries(keys).filter(([binding]) => !binding.includes(own))),
    }),
  );
}

export function getCheckoutIdempotencyKey(operation: string, identity: string): string {
  const state = checkoutAttemptState();
  const binding = `${operation}:${identity}`;
  const existing = state.keys[binding];
  if (existing && (!existing.expiresAt || existing.expiresAt > Date.now())) return existing.key;
  const key = `booking-web:${operation}:${randomToken()}`;
  state.keys[binding] = { key };
  safeSet(CHECKOUT_ATTEMPT_KEY, JSON.stringify(state));
  return key;
}

export function expireCheckoutIdempotencyKeyAt(
  operation: string,
  identity: string,
  expiresAt: string | undefined,
  expectedKey?: string,
): void {
  if (!expiresAt) return;
  const timestamp = new Date(expiresAt).getTime();
  if (!Number.isFinite(timestamp)) return;
  const state = checkoutAttemptState();
  const binding = `${operation}:${identity}`;
  const existing = state.keys[binding];
  if (!existing || (expectedKey !== undefined && existing.key !== expectedKey)) return;
  state.keys[binding] = { ...existing, expiresAt: timestamp };
  safeSet(CHECKOUT_ATTEMPT_KEY, JSON.stringify(state));
}

type CheckoutAttemptState = {
  keys: Record<string, { key: string; expiresAt?: number }>;
};

function checkoutAttemptState(): CheckoutAttemptState {
  const raw = safeGet(CHECKOUT_ATTEMPT_KEY);
  if (!raw) return { keys: {} };
  try {
    const parsed = JSON.parse(raw) as Partial<CheckoutAttemptState>;
    return parsed.keys && typeof parsed.keys === "object" ? { keys: parsed.keys } : { keys: {} };
  } catch {
    return { keys: {} };
  }
}

function randomToken(): string {
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function readGuestDetails(): GuestDetailsDraft | null {
  const raw = safeGet(GUEST_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as GuestDetailsDraft;
  } catch {
    return null;
  }
}

const BOOKING_STATUSES: Booking["status"][] = [
  "confirmed",
  "pending",
  "cancelled",
  "declined",
  "expired",
  "draft",
  "checked_in",
  "checked_out",
  "no_show",
];

const PAYMENT_METHODS = [
  "card",
  "credit_card",
  "pay_at_property",
  "cash",
  "xendit",
  "bank_transfer",
  "paypal",
  "manual_card",
  "other",
] as const;

const PAYMENT_STATUSES = [
  "unpaid",
  "pending",
  "authorized",
  "captured",
  "partially_paid",
  "paid",
  "refunded",
  "waived",
  "failed",
  "cancelled",
] as const;

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function cardLast4(value: unknown): string | null {
  const digits = nonEmptyString(value);
  return digits && /^\d{4}$/.test(digits) ? digits : null;
}

function nonNegativeNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function nonNegativeInteger(value: unknown, fallback = 0): number {
  const number = nonNegativeNumber(value, fallback);
  return Number.isInteger(number) ? number : fallback;
}

function isoDate(value: unknown): string | null {
  const date = nonEmptyString(value);
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const parsed = new Date(`${date}T00:00:00.000Z`);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date ? null : date;
}

function nightsBetween(checkIn: string, checkOut: string): number {
  if (!checkIn || !checkOut) return 0;
  const difference =
    new Date(`${checkOut}T00:00:00.000Z`).getTime() -
    new Date(`${checkIn}T00:00:00.000Z`).getTime();
  return difference > 0 ? Math.round(difference / 86_400_000) : 0;
}

function bookingStatus(value: unknown): Booking["status"] | null {
  if (value === "canceled") return "cancelled";
  if (value === "pending_payment") return "pending";
  // Migrated legacy rows (VAY-2163): "completed" is a checked-out stay. A no-show stays one: the
  // pages show it as a past stay (VAY-2183).
  if (value === "completed") return "checked_out";
  return BOOKING_STATUSES.includes(value as Booking["status"])
    ? (value as Booking["status"])
    : null;
}

function paymentMethod(value: unknown): string | null {
  return PAYMENT_METHODS.includes(value as (typeof PAYMENT_METHODS)[number])
    ? (value as string)
    : null;
}

function paymentStatus(value: unknown): string | null {
  if (value === "canceled") return "cancelled";
  return PAYMENT_STATUSES.includes(value as (typeof PAYMENT_STATUSES)[number])
    ? (value as string)
    : null;
}

function nonEmptyStrings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => Boolean(nonEmptyString(item)))
    : [];
}

/** VAY-2320: the booked rooms when the API sends them whole; anything malformed means none. */
function bookedRooms(value: unknown): BookedRoom[] | undefined {
  if (!Array.isArray(value) || value.length < 1 || value.length > 99) return undefined;
  const rooms: BookedRoom[] = [];
  for (const room of value as Record<string, unknown>[]) {
    const c = room?.cancellation as Record<string, unknown> | null | undefined;
    const days = Number.isInteger(c?.days) && (c?.days as number) >= 0 ? (c?.days as number) : null;
    // A partial refund keeps its last refund day when the API sends one (VAY-2428).
    const cancellation =
      c?.kind === "non_refundable" || (c?.kind === "partial_refund" && days === null)
        ? { kind: c.kind }
        : (c?.kind === "free_until_days_before_arrival" || c?.kind === "partial_refund") &&
            days !== null
          ? { kind: c.kind, days }
          : null;
    if (
      !room ||
      typeof room.roomTypeId !== "string" ||
      !Number.isInteger(room.adults) ||
      !Number.isInteger(room.children)
    )
      return undefined;
    rooms.push({
      roomTypeId: room.roomTypeId,
      roomName: typeof room.roomName === "string" ? room.roomName : null,
      mealPlan: typeof room.mealPlan === "string" ? room.mealPlan : null,
      adults: room.adults as number,
      children: room.children as number,
      cancellation: cancellation as BookedRoom["cancellation"],
    });
  }
  return rooms;
}

/**
 * Converts the compact target-checkout response into the stable confirmation
 * shape. Server-owned booking facts win; checkout-owned display fields (room,
 * guest and chosen payment method) are carried from the page instead of being
 * guessed from fields the public response intentionally does not expose.
 */
export function toConfirmationBooking(
  source: BookingConfirmationSource,
  context: BookingConfirmationContext = {},
): Booking {
  const checkIn = isoDate(source.checkIn) ?? isoDate(context.checkIn) ?? "";
  const checkOut = isoDate(source.checkOut) ?? isoDate(context.checkOut) ?? "";
  const derivedNights = nightsBetween(checkIn, checkOut);
  const sourceNights = nonNegativeInteger(source.nights);
  const contextNights = nonNegativeInteger(context.nights);
  const hasSourceBookingStatus =
    Object.prototype.hasOwnProperty.call(source, "status") && source.status !== undefined;
  const hasSourcePaymentStatus =
    Object.prototype.hasOwnProperty.call(source, "paymentStatus") &&
    source.paymentStatus !== undefined;

  return {
    roomSelection: source.roomSelection,
    roomLines: source.roomLines,
    ...(bookedRooms(source.bookedRooms) && { bookedRooms: bookedRooms(source.bookedRooms)! }),
    id:
      nonEmptyString(source.guestBookingId) ??
      nonEmptyString(source.id) ??
      nonEmptyString(context.id) ??
      "",
    bookingReference:
      nonEmptyString(source.bookingReference) ?? nonEmptyString(context.bookingReference) ?? "",
    hotelName: nonEmptyString(context.hotelName) ?? nonEmptyString(source.hotelName) ?? "",
    roomName: source.roomSelection
      ? (nonEmptyString(source.roomName) ?? "")
      : (nonEmptyString(context.roomName) ?? nonEmptyString(source.roomName) ?? ""),
    guestFirstName:
      nonEmptyString(context.guestFirstName) ?? nonEmptyString(source.guestFirstName) ?? "",
    guestLastName:
      nonEmptyString(context.guestLastName) ?? nonEmptyString(source.guestLastName) ?? "",
    guestEmail: nonEmptyString(context.guestEmail) ?? nonEmptyString(source.guestEmail) ?? "",
    checkIn,
    checkOut,
    nights: derivedNights || sourceNights || contextNights,
    adults: nonNegativeInteger(source.adults, nonNegativeInteger(context.adults)),
    children: nonNegativeInteger(source.children, nonNegativeInteger(context.children)),
    nightlyRate: nonNegativeNumber(source.nightlyRate, nonNegativeNumber(context.nightlyRate)),
    numberOfRooms: nonNegativeInteger(
      source.roomCount ?? source.numberOfRooms,
      Math.max(nonNegativeInteger(context.numberOfRooms, 1), 1),
    ),
    totalAmount: nonNegativeNumber(source.totalAmount, nonNegativeNumber(context.totalAmount)),
    depositRequired: source.depositRequired ?? context.depositRequired,
    depositPercentage: nonNegativeNumber(
      source.depositPercentage,
      nonNegativeNumber(context.depositPercentage),
    ),
    depositAmount: nonNegativeNumber(
      source.depositAmount,
      nonNegativeNumber(context.depositAmount),
    ),
    balanceAmount: nonNegativeNumber(
      source.balanceAmount,
      nonNegativeNumber(context.balanceAmount),
    ),
    addonTotal: nonNegativeNumber(source.addonTotal, nonNegativeNumber(context.addonTotal)),
    addonIds: context.addonIds ?? source.addonIds,
    addonNames: context.addonNames ?? source.addonNames,
    addonQuantities: context.addonQuantities ?? source.addonQuantities,
    addonPackageQuantities: context.addonPackageQuantities ?? source.addonPackageQuantities,
    addonDates: context.addonDates ?? source.addonDates,
    // VAY-2545: only the server's word: the booking holds the perk only if its offer gave it.
    ...(nonEmptyString(source.conciergePerk) && {
      conciergePerk: nonEmptyString(source.conciergePerk)!,
    }),
    currency:
      nonEmptyString(source.currency)?.toUpperCase() ??
      nonEmptyString(context.currency)?.toUpperCase() ??
      "EUR",
    status: hasSourceBookingStatus
      ? (bookingStatus(source.status) ?? "pending")
      : (bookingStatus(context.status) ?? "pending"),
    paymentMethod: paymentMethod(context.paymentMethod) ?? paymentMethod(source.paymentMethod),
    paymentStatus: hasSourcePaymentStatus
      ? paymentStatus(source.paymentStatus)
      : paymentStatus(context.paymentStatus),
    paymentDeadline:
      nonEmptyString(source.paymentDeadline) ?? nonEmptyString(context.paymentDeadline),
    bankTransferDetails:
      nonEmptyString(source.bankTransferDetails) ?? nonEmptyString(context.bankTransferDetails),
    unitNames:
      nonEmptyStrings(source.unitNames).length > 0
        ? nonEmptyStrings(source.unitNames)
        : nonEmptyStrings(context.unitNames),
    cancelledAt: nonEmptyString(source.cancelledAt) ?? nonEmptyString(context.cancelledAt),
    cardBrand: nonEmptyString(source.cardBrand) ?? nonEmptyString(context.cardBrand),
    cardLast4: cardLast4(source.cardLast4) ?? cardLast4(context.cardLast4),
    hostResponseDeadline:
      nonEmptyString(source.hostResponseDeadline) ?? nonEmptyString(context.hostResponseDeadline),
    // VAY-2183: only the server says a stay has ended.
    ...(source.stayEnded === true && { stayEnded: true }),
    createdAt: nonEmptyString(source.createdAt) ?? nonEmptyString(context.createdAt) ?? "",
  };
}

export function saveLastBooking(booking: Booking): void {
  safeSet(LAST_BOOKING_KEY, JSON.stringify({ ...booking, bankTransferDetails: null }));
}

export function readLastBooking(): Booking | null {
  const raw = safeGet(LAST_BOOKING_KEY);
  if (!raw) return null;
  try {
    const booking = JSON.parse(raw) as Booking;
    booking.bankTransferDetails = null;
    saveLastBooking(booking);
    return booking;
  } catch {
    return null;
  }
}
