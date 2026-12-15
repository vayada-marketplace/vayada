import {
  bookedPolicyBlocks,
  cancellationLine,
  type BookedStayCancellation,
} from "@vayada/domain-booking/replacement-pricing";
import { pricingCurrencyScale } from "@vayada/domain-pms";
import {
  isBookingPageLanguage,
  paymentMethodLabelKey,
  type BookingPageLanguage,
} from "@vayada/locale-constants";
import { createHash } from "node:crypto";
import type { PoolClient, QueryResultRow } from "pg";
import { bookedAddonLinesSql, groupBookedAddonLines } from "../domains/bookedAddonLines.js";
import type { MapPin } from "../domains/bookingLocationMap.js";
import {
  loadOpenPricingBookingCancellationTerms,
  localDate,
} from "../domains/pricingBookingCancellation.js";
import {
  BOOKED_ROOM_PLACES_SQL,
  PROPERTY_PLACE_SQL,
  stayPlaces,
  type StayPropertyLocation,
} from "../domains/stayPlaces.js";

import { GUEST_EMAIL_TEXTS, type GuestEmailTexts } from "./bookingEmailTexts.js";

export type { StayPropertyLocation } from "../domains/stayPlaces.js";

export const BOOKING_EMAIL_QUEUE = "platform.email";
const BOOKING_LIFECYCLE_EMAIL_JOB_TYPE_BY_KIND = {
  reserved_pending_payment: "email.booking-reserved-pending-payment",
  final_confirmation: "email.booking-final-confirmation",
  request_received: "email.booking-request-received",
  booking_accepted: "email.booking-accepted",
  booking_rejected: "email.booking-rejected",
  booking_canceled: "email.booking-canceled",
  booking_updated: "email.booking-updated",
  booking_expired: "email.booking-expired",
  host_new_booking: "email.booking-host-new-booking",
  host_review_required: "email.booking-host-review-required",
  host_request_expired: "email.booking-host-request-expired",
  host_payment_pending: "email.booking-host-payment-pending",
  host_payment_expired: "email.booking-host-payment-expired",
  // VAY-2476: the guest cancelled on the booking page.
  host_booking_canceled: "email.booking-host-booking-canceled",
  payment_reminder: "email.booking-payment-reminder",
  // VAY-2360: extras a booked guest asks for, and the hotel's answer.
  host_extras_requested: "email.booking-host-extras-requested",
  extras_accepted: "email.booking-extras-accepted",
  extras_declined: "email.booking-extras-declined",
} as const;

export type BookingLifecycleEmailKind = keyof typeof BOOKING_LIFECYCLE_EMAIL_JOB_TYPE_BY_KIND;

export const BOOKING_RESERVED_PENDING_PAYMENT_EMAIL_JOB_TYPE =
  BOOKING_LIFECYCLE_EMAIL_JOB_TYPE_BY_KIND.reserved_pending_payment;
export const BOOKING_FINAL_CONFIRMATION_EMAIL_JOB_TYPE =
  BOOKING_LIFECYCLE_EMAIL_JOB_TYPE_BY_KIND.final_confirmation;
export const BOOKING_LIFECYCLE_EMAIL_JOB_TYPES = Object.values(
  BOOKING_LIFECYCLE_EMAIL_JOB_TYPE_BY_KIND,
);

export type BookingNotificationRecipientRole = "guest" | "host";

/** VAY-2492: the `guest_booking.created` reason of a booking the hotel made in the PMS calendar. */
export const PMS_MANUAL_BOOKING_CREATED_REASON = "pms_manual_booking";

export type BookingLifecycleTransition = {
  revision?: string;
  eventType: string;
  fromStatus?: string | null;
  toStatus: string;
  reason?: string | null;
};

export type BookingLifecycleEmailInput = {
  guestMessage?: string;
  /** VAY-2360: the extras of a guest's request, priced for the stay, in minor units. */
  extras?: {
    items: ReadonlyArray<{ name: string; amountMinor: string }>;
    totalMinor: string;
    currency: string;
  };
  resendKey?: string;
  /** VAY-2476: what the guest's own cancel does with their money. */
  cancellationMoney?: BookingCancellationMoney;
  kind: BookingLifecycleEmailKind;
  occurredAt: string;
  correlationId?: string | null;
  causationId?: string | null;
  actor?: { type: "user" | "system" | "provider" | "migration"; userId?: string | null };
  paymentDeadlineAt?: string | null;
  bankTransferDetails?: unknown;
  source?: string;
  recipient?: { role: BookingNotificationRecipientRole; email: string | null };
  transition?: BookingLifecycleTransition;
  booking: {
    propertyId: string;
    guestBookingId: string;
    bookingReference: string;
    guestEmail: string | null;
    guestName?: string | null;
    propertyName?: string | null;
    /** The hotel's IANA time zone, for deadlines; UTC when unknown. */
    propertyTimeZone?: string | null;
    checkIn: string | Date;
    checkOut: string | Date;
    totalAmount?: string | number | null;
    balanceAmount?: string | number | null;
    currency?: string | null;
    paymentMethod?: string | null;
    /** The booked extras' lines (`bookedAddonLinesSql`); the email words them. */
    addonLines?: unknown;
    roomCount?: number;
    accommodation?: string | null;
    adults?: number;
    children?: number;
    specialRequests?: string | null;
    bookingMetadata?: unknown;
    /** The property's address, arrival directions and pin, for "Where you'll stay" (VAY-2322). */
    propertyLocation?: StayPropertyLocation | null;
    /** The booked room types with their saved locations and how many of each, in booking order. */
    bookedRooms?: Array<{ name: string; attributes: unknown; count?: number }> | null;
    /** VAY-2392: a pricing stay's booked terms, for the confirmation emails' cancellation line. */
    cancellation?: BookingEmailCancellation | null;
  };
};

export type BookingEmailCancellation = BookedStayCancellation & {
  currency: string;
  timeZone: string;
};

/** VAY-2476: a guest's own cancel, in the stay currency's minor units, as its cancel preview showed it. */
export type BookingCancellationMoney = {
  currency: string;
  /** Paid by card when booking; "0" when nothing was paid online. */
  paidMinor: string;
  /** What goes back to the card. */
  refundMinor: string;
  /** What the booked terms keep: with nothing paid, a fee the hotel may charge. */
  feeMinor: string;
};

export type BookingTransitionNotificationInput = {
  guestMessage?: string;
  cancellationMoney?: BookingCancellationMoney;
  propertyId: string;
  guestBookingId: string;
  occurredAt: string;
  transition: BookingLifecycleTransition;
  correlationId?: string | null;
  causationId?: string | null;
  actor?: BookingLifecycleEmailInput["actor"];
  source?: string;
  paymentDeadlineAt?: string | null;
  bankTransferDetails?: unknown;
};

export type BookingLifecycleEmailEnqueueResult = {
  eventId: string;
  jobId: string;
  jobType: string;
  jobKey: string;
  status: "queued" | "idempotent_replay";
};

type Queryable = {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ): Promise<{ rows: T[] }>;
};

export async function enqueueBookingLifecycleEmailJob(
  queryable: Queryable,
  input: BookingLifecycleEmailInput,
): Promise<BookingLifecycleEmailEnqueueResult> {
  if (record(input.booking.bookingMetadata)["airbnbMoneyStatus"] === "unverified")
    throw new Error("booking_amount_unverified");
  const recipientRole = input.recipient?.role ?? "guest";
  const to = normalizeEmail(input.recipient ? input.recipient.email : input.booking.guestEmail);

  if (recipientRole === "host" && !to) {
    throw new Error("A valid host notification recipient is required.");
  }

  const jobType = bookingLifecycleEmailJobType(input.kind);
  const eventType = `booking.notification.${input.kind}_requested`;
  const transition = input.transition ?? legacyTransition(input.kind);
  const jobKey =
    input.resendKey ??
    bookingLifecycleEmailJobKey(
      input.kind,
      input.booking.guestBookingId,
      recipientRole,
      transition,
    );
  const keyHash = sha256(jobKey);
  const copy = emailCopy(input);
  const requiresBankTransferInstructions =
    recipientRole === "guest" &&
    input.booking.paymentMethod === "bank_transfer" &&
    ["request_received", "reserved_pending_payment", "payment_reminder"].includes(input.kind);
  // VAY-2707: the bank details added when sent are labelled in the guest's language.
  const bankLanguage = requiresBankTransferInstructions ? guestEmailLanguage(input.booking) : null;
  const payload = {
    emailProduct: "booking",
    to,
    ...copy,
    bookingReference: input.booking.bookingReference,
    paymentDeadlineAt: input.paymentDeadlineAt ?? null,
    requiresBankTransferInstructions,
    ...(bankLanguage ? { guestLanguage: bankLanguage } : {}),
    recipientRole,
    notificationType: input.kind,
    transition,
    ...(input.resendKey ? { resentByUserId: input.actor?.userId } : {}),
    // VAY-2099: the sender adds the PMS origin (AUTH_PMS_WEB_ORIGIN) for a link to the request.
    // The link names the hotel, so a login with several hotels opens the booking under this one.
    ...(input.kind === "host_review_required"
      ? {
          pmsBookingPath: `/bookings/${encodeURIComponent(input.booking.guestBookingId)}?property=${encodeURIComponent(input.booking.propertyId)}`,
        }
      : {}),
  };
  const actorType = input.actor?.type ?? "system";

  const event = await queryable.query<QueryResultRow & { eventId: string }>(
    `WITH inserted AS (
       INSERT INTO platform.domain_events (
         source_system, event_key, event_type, event_version, occurred_at,
         tenant_scope, property_id, resource_product, resource_type, resource_id,
         actor_type, actor_user_id, correlation_id, causation_id,
         idempotency_key_hash, payload, event_metadata, privacy_scope
       )
       VALUES (
         'booking', $1, $2, 1, $3::timestamptz,
         'property', $4::uuid, 'booking', 'guest_booking', $5,
         $6, $7::uuid, $8, $9,
         $10, $11::jsonb, $12::jsonb, 'confidential'
       )
       ON CONFLICT (source_system, event_key) DO NOTHING
       RETURNING id::text AS "eventId"
     )
     SELECT "eventId" FROM inserted
     UNION ALL
     SELECT id::text AS "eventId"
     FROM platform.domain_events
     WHERE source_system = 'booking'
       AND event_key = $1
     LIMIT 1`,
    [
      jobKey,
      eventType,
      input.occurredAt,
      input.booking.propertyId,
      input.booking.guestBookingId,
      actorType,
      input.actor?.userId ?? null,
      input.correlationId ?? null,
      input.causationId ?? null,
      keyHash,
      JSON.stringify(payload),
      JSON.stringify({ source: input.source ?? "apps/api-booking-email-lifecycle" }),
    ],
  );
  const eventId = event.rows[0]?.eventId;
  if (!eventId) throw new Error("Booking lifecycle email event was not persisted.");

  const job = await queryable.query<QueryResultRow & { jobId: string; replay: boolean }>(
    `WITH inserted AS (
       INSERT INTO platform.jobs (
         job_key, queue_name, job_type, source_domain_event_id,
         tenant_scope, property_id, resource_product, resource_type, resource_id,
         correlation_id, idempotency_key_hash, payload, job_metadata
       )
       VALUES (
         $1, $2, $3, $4::uuid,
         'property', $5::uuid, 'booking', 'guest_booking', $6,
         $7, $8, $9::jsonb, $10::jsonb
       )
       ON CONFLICT (queue_name, job_key) DO NOTHING
       RETURNING id::text AS "jobId", false AS replay
     )
     SELECT "jobId", replay FROM inserted
     UNION ALL
     SELECT id::text AS "jobId", true AS replay
     FROM platform.jobs
     WHERE queue_name = $2
       AND job_key = $1
     LIMIT 1`,
    [
      jobKey,
      BOOKING_EMAIL_QUEUE,
      jobType,
      eventId,
      input.booking.propertyId,
      input.booking.guestBookingId,
      input.correlationId ?? null,
      keyHash,
      JSON.stringify(payload),
      JSON.stringify({
        template: copy.template,
        source: input.source ?? "apps/api-booking-email-lifecycle",
        recipientRole,
        notificationType: input.kind,
        transition,
      }),
    ],
  );
  const jobRow = job.rows[0];
  if (!jobRow) throw new Error("Booking lifecycle email job was not persisted.");

  await queryable.query(
    `INSERT INTO platform.product_audit_events (
       audit_key, product, action, action_version, occurred_at,
       tenant_scope, property_id, actor_type, actor_user_id,
       target_resource_product, target_resource_type, target_resource_id,
       domain_event_id, job_id, correlation_id, causation_id,
       redacted_payload, private_payload, audit_metadata, retention_class, privacy_scope
     )
     VALUES (
       $1, 'booking', $2, 1, $3::timestamptz,
       'property', $4::uuid, $5, $6::uuid,
       'booking', 'guest_booking', $7,
       $8::uuid, $9::uuid, $10, $11,
       $12::jsonb, $13::jsonb, $14::jsonb, 'guest_pii', 'confidential'
     )
     ON CONFLICT (product, audit_key) DO NOTHING`,
    [
      `booking.email.audit:${jobKey}`,
      eventType,
      input.occurredAt,
      input.booking.propertyId,
      actorType,
      input.actor?.userId ?? null,
      input.booking.guestBookingId,
      eventId,
      jobRow.jobId,
      input.correlationId ?? null,
      input.causationId ?? null,
      JSON.stringify({
        template: copy.template,
        bookingReference: input.booking.bookingReference,
        paymentMethod: input.booking.paymentMethod ?? null,
        recipientRole,
        notificationType: input.kind,
        transition,
      }),
      JSON.stringify({ to, subject: copy.subject }),
      JSON.stringify({ jobType, jobKey }),
    ],
  );

  return {
    eventId,
    jobId: jobRow.jobId,
    jobType,
    jobKey,
    status: jobRow.replay ? "idempotent_replay" : "queued",
  };
}

/**
 * The hotel's address for booking emails: its operations email, else a general one from the
 * platform or the booking setup. Concierge's hotel emails go there too (VAY-2552).
 */
export const hotelBookingEmailSql = (propertyId: string) => `
       SELECT contact.value
       FROM hotel_catalog.property_contact_channels contact
       WHERE contact.property_id = ${propertyId}
         AND contact.channel_type = 'email'
         AND (
           contact.purpose = 'operations'
           OR (contact.purpose = 'general' AND contact.source_system IN ('platform', 'booking'))
         )
         AND trim(contact.value) ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
       ORDER BY (contact.purpose = 'operations') DESC,
                (contact.source_system = 'platform') DESC,
                contact.updated_at DESC,
                contact.id
       LIMIT 1`;

type BookingNotificationSnapshot = QueryResultRow & {
  propertyId: string;
  guestBookingId: string;
  bookingReference: string;
  guestEmail: string | null;
  guestName: string | null;
  hostEmail: string | null;
  propertyName: string;
  propertyTimeZone: string | null;
  checkIn: string;
  checkOut: string;
  totalAmount: string;
  balanceAmount: string;
  currency: string;
  paymentMethod: string | null;
  bookingMetadata: unknown;
  status: string;
  roomCount: number;
  accommodation: string | null;
  adults: number;
  children: number;
  specialRequests: string | null;
  addonLines: unknown;
  propertyLocation: StayPropertyLocation | null;
  bookedRooms: Array<{ name: string; attributes: unknown; count?: number }>;
  cancellation?: BookingEmailCancellation | null;
};

export async function loadBookingNotificationSnapshot(
  queryable: Queryable,
  input: { propertyId: string; guestBookingId: string },
): Promise<BookingNotificationSnapshot | null> {
  const result = await queryable.query<BookingNotificationSnapshot>(
    `SELECT
       booking.property_id::text AS "propertyId",
       booking.id::text AS "guestBookingId",
       booking.public_reference AS "bookingReference",
       guest.email AS "guestEmail",
       NULLIF(trim(concat_ws(' ', guest.first_name, guest.last_name)), '') AS "guestName",
       host_contact.value AS "hostEmail",
       property.display_name AS "propertyName",
       location.timezone AS "propertyTimeZone",
       location.place AS "propertyLocation",
       booking.check_in::text AS "checkIn",
       booking.check_out::text AS "checkOut",
       booking.total_amount::text AS "totalAmount",
       booking.balance_amount::text AS "balanceAmount",
       booking.currency,
       COALESCE(booking.booking_metadata ->> 'paymentMethod', booking.expected_payment_method) AS "paymentMethod",
       booking.booking_metadata AS "bookingMetadata",
       -- VAY-2320: a pricing booking names its booked rooms ("2 × Deluxe + Garden Room").
       COALESCE(booking.booking_metadata #>> '{selectedOffer,roomName}', (
         SELECT string_agg(
                  CASE WHEN booked.count > 1 THEN booked.count || ' × ' ELSE '' END || booked.name,
                  ' + ' ORDER BY booked.first_position)
         FROM (
           SELECT room_type.name, count(*) AS count, min(selection.position) AS first_position
           FROM jsonb_array_elements(
             CASE WHEN jsonb_typeof(booking.booking_metadata->'pricingSelections') = 'array'
               THEN booking.booking_metadata->'pricingSelections' ELSE '[]'::jsonb END
           ) WITH ORDINALITY AS selection(value, position)
           JOIN pms.room_types room_type
             ON room_type.id::text = selection.value->>'roomTypeId'
            AND room_type.property_id = booking.property_id
           GROUP BY room_type.id, room_type.name
         ) booked
       ), (
         -- VAY-2492: a booking made in the PMS calendar names its assigned rooms' types the same way.
         SELECT string_agg(
                  CASE WHEN booked.count > 1 THEN booked.count || ' × ' ELSE '' END || booked.name,
                  ' + ' ORDER BY booked.first_position)
         FROM (
           SELECT room_type.name, count(*) AS count, min(assignment.position) AS first_position
           FROM pms.operational_booking_assignments assignment
           JOIN pms.room_types room_type
             ON room_type.id = assignment.room_type_id
            AND room_type.property_id = booking.property_id
           WHERE booking.source_system = 'pms'
             AND assignment.guest_booking_id = booking.id
             AND assignment.property_id = booking.property_id
             AND assignment.assignment_status <> 'canceled'
           GROUP BY room_type.id, room_type.name
         ) booked
       )) AS accommodation,
       booking.lifecycle_status AS status, booking.adults, booking.children, booking.room_count AS "roomCount",
       guest.special_requests AS "specialRequests",
       ${bookedAddonLinesSql("booking")} AS "addonLines",
       -- VAY-2322: the booked room types and their places, for "Where you'll stay": the PMS's rooms (a room
       -- can move to another type; a canceled one is gone), else the booked pricing rooms, else the booked
       -- offer's room lines, else its room.
       ${BOOKED_ROOM_PLACES_SQL} AS "bookedRooms"
     FROM booking.guest_bookings booking
     JOIN hotel_catalog.properties property ON property.id = booking.property_id
     LEFT JOIN LATERAL (
       SELECT location.timezone,
              ${PROPERTY_PLACE_SQL} AS place
       FROM hotel_catalog.property_locations location
       WHERE location.property_id = booking.property_id
       LIMIT 1
     ) location ON TRUE
     LEFT JOIN LATERAL (
       SELECT booking_guest.first_name, booking_guest.last_name, booking_guest.email, booking_guest.special_requests
       FROM booking.booking_guests booking_guest
       WHERE booking_guest.guest_booking_id = booking.id
         AND booking_guest.guest_role IN ('booker', 'primary_guest')
       -- The id settles a tie, as the reservation read does, so a card shows this same guest.
       ORDER BY (booking_guest.guest_role = 'booker') DESC, booking_guest.created_at, booking_guest.id
       LIMIT 1
     ) guest ON TRUE
     LEFT JOIN LATERAL (${hotelBookingEmailSql("booking.property_id")}) host_contact ON TRUE
     WHERE booking.property_id = $1::uuid
       AND booking.id = $2::uuid
     LIMIT 1`,
    [input.propertyId, input.guestBookingId],
  );
  return result.rows[0] ?? null;
}

/** VAY-2428: the booked extras for the "Add-ons" line, each once with its days, as the confirmation page lists
 * them: "Breakfast × 2 (1 Nov – 2 Nov), Airport transfer × 1 (Sun 1 Nov)". Null without extras. */
export function bookedAddonsText(lines: unknown, dates = EN.dates): string | null {
  const extras = groupBookedAddonLines(lines).map(({ name, quantity, dates: serviceDates }) => {
    const days = extraDays(serviceDates, dates);
    return `${name} × ${quantity}${days ? ` (${days})` : ""}`;
  });
  return extras.length ? extras.join(", ") : null;
}

/** When an extra happens, in the email's dates (PMS's formatServiceDays in English): "Sun 1 Nov"; "1 Nov – 3 Nov"
 * over consecutive days, "Sun 1 Nov · Tue 3 Nov" otherwise; null without a day. */
function extraDays(dates: readonly string[], locale: string): string | null {
  const days = dates.filter((date) => Number.isFinite(Date.parse(`${date}T00:00:00Z`)));
  const day = (date: string, weekday: boolean) =>
    new Date(`${date}T00:00:00Z`).toLocaleDateString(locale, {
      ...(weekday ? { weekday: "short" as const } : {}),
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    });
  if (!days.length) return null;
  if (days.length === 1) return day(days[0]!, true);
  const consecutive = days.every(
    (date, index) => index === 0 || Date.parse(date) - Date.parse(days[index - 1]!) === 86400000,
  );
  return consecutive
    ? `${day(days[0]!, false)} – ${day(days[days.length - 1]!, false)}`
    : days.map((date) => day(date, true)).join(" · ");
}

/** The emails whose guest copy has the cancellation line. */
const CANCELLATION_LINE_KINDS: ReadonlySet<BookingLifecycleEmailKind> = new Set([
  "final_confirmation",
  "booking_accepted",
]);

/** VAY-2392: the terms a confirmed pricing stay's confirmation email words, as its confirmation page does: the
 * ones the cancel route would apply at `at`, with the rooms' names. Null for other bookings, once a room has
 * started, and for terms the cancel route couldn't use. */
export async function loadBookingEmailCancellation(
  queryable: Queryable,
  booking: BookingNotificationSnapshot,
  at: Date,
): Promise<BookingEmailCancellation | null> {
  if (
    booking.status !== "confirmed" ||
    record(booking.bookingMetadata)["targetSource"] !== "pricing_quote_draft"
  )
    return null;
  const terms = await loadOpenPricingBookingCancellationTerms(
    queryable as Pick<PoolClient, "query">,
    {
      propertyId: booking.propertyId,
      guestBookingId: booking.guestBookingId,
      stay: {
        checkIn: booking.checkIn,
        checkOut: booking.checkOut,
        roomCount: booking.roomCount,
        currency: booking.currency,
      },
    },
    at,
  );
  if (!terms) return null;
  const names = new Map(
    (
      await queryable.query<{ id: string; name: string }>(
        `SELECT id::text AS id, name FROM pms.room_types WHERE property_id = $1::uuid AND id = ANY($2::uuid[])`,
        [booking.propertyId, terms.rooms.map((room) => room.roomTypeId ?? null)],
      )
    ).rows.map((row) => [row.id, row.name]),
  );
  return {
    checkIn: terms.checkIn,
    bookedOn: terms.bookedOn,
    currency: terms.currency,
    timeZone: terms.timeZone,
    totalMinor: terms.totalMinor,
    rooms: terms.rooms.map((room) => ({
      roomName: names.get(room.roomTypeId ?? "") ?? null,
      cancellation: room.cancellation,
      subtotalMinor: room.subtotalMinor,
    })),
  };
}

export async function enqueueBookingTransitionNotifications(
  queryable: Queryable,
  input: BookingTransitionNotificationInput,
): Promise<BookingLifecycleEmailEnqueueResult[]> {
  const snapshot = await loadBookingNotificationSnapshot(queryable, input);
  if (!snapshot) throw new Error("Booking notification snapshot was not found.");
  if (record(snapshot.bookingMetadata)["airbnbMoneyStatus"] === "unverified") return [];

  const notifications = notificationsForTransition(input.transition, snapshot);
  // Only the guest's confirmation emails read the booked terms (VAY-2392).
  const booking = notifications.some(
    (notification) =>
      notification.role === "guest" && CANCELLATION_LINE_KINDS.has(notification.kind),
  )
    ? {
        ...snapshot,
        cancellation: await loadBookingEmailCancellation(
          queryable,
          snapshot,
          new Date(input.occurredAt),
        ),
      }
    : snapshot;
  const enqueued: BookingLifecycleEmailEnqueueResult[] = [];
  for (const notification of notifications) {
    const recipientEmail = notification.role === "guest" ? booking.guestEmail : booking.hostEmail;
    // A booking an AI change made without a guest email (VAY-2525) has no guest to tell: record
    // it as for a hotel without a reservations address, instead of a job that can never be sent.
    if (!normalizeEmail(recipientEmail)) {
      const key = bookingLifecycleEmailJobKey(
        notification.kind,
        booking.guestBookingId,
        notification.role,
        input.transition,
      );
      await queryable.query(
        `INSERT INTO platform.product_audit_events (
           audit_key, product, action, action_version, occurred_at,
           tenant_scope, property_id, actor_type, actor_user_id,
           target_resource_product, target_resource_type, target_resource_id,
           correlation_id, causation_id, redacted_payload,
           private_payload, audit_metadata, retention_class, privacy_scope
         ) VALUES (
           $1, 'booking', 'booking.notification.missing_recipient', 1, $2::timestamptz,
           'property', $3::uuid, $4, $5::uuid,
           'booking', 'guest_booking', $6,
           $7, $8, $9::jsonb, '{}'::jsonb, '{}'::jsonb, 'guest_pii', 'confidential'
         ) ON CONFLICT (product, audit_key) DO NOTHING`,
        [
          `booking.email.missing-recipient:${key}`,
          input.occurredAt,
          booking.propertyId,
          input.actor?.type ?? "system",
          input.actor?.userId ?? null,
          booking.guestBookingId,
          input.correlationId ?? null,
          input.causationId ?? null,
          JSON.stringify({
            outcome: "blocked",
            reason: `${notification.role}_recipient_missing`,
            recipientRole: notification.role,
            notificationType: notification.kind,
            transition: input.transition,
          }),
        ],
      );
      continue;
    }
    const queued = await enqueueBookingLifecycleEmailJob(queryable, {
      kind: notification.kind,
      guestMessage: input.guestMessage,
      cancellationMoney: input.cancellationMoney,
      occurredAt: input.occurredAt,
      correlationId: input.correlationId,
      causationId: input.causationId,
      actor: input.actor,
      paymentDeadlineAt: input.paymentDeadlineAt,
      source: input.source,
      recipient: { role: notification.role, email: recipientEmail },
      transition: input.transition,
      booking,
    });
    enqueued.push(queued);
  }
  return enqueued;
}

export function bookingLifecycleEmailJobType(kind: BookingLifecycleEmailKind): string {
  return BOOKING_LIFECYCLE_EMAIL_JOB_TYPE_BY_KIND[kind];
}

export function bookingLifecycleEmailJobKey(
  kind: BookingLifecycleEmailKind,
  guestBookingId: string,
  recipientRole: BookingNotificationRecipientRole = "guest",
  transition: BookingLifecycleTransition = legacyTransition(kind),
): string {
  const transitionKey = [
    transition.eventType,
    transition.fromStatus ?? "none",
    transition.toStatus,
    transition.reason ?? "none",
    ...(transition.revision ? [transition.revision] : []),
  ]
    .join("-")
    .replace(/[^a-z0-9_.-]/gi, "-")
    .toLowerCase();
  return `${bookingLifecycleEmailJobType(kind)}:booking:${guestBookingId}:transition:${transitionKey}:recipient:${recipientRole}:${kind}:v1`;
}

/** Every email that isn't translated yet, and every guest without a saved page language. */
const EN = GUEST_EMAIL_TEXTS.en;

/** VAY-2680: the words for a guest's email: the booking page's language saved with the booking, once
 * GUEST_EMAIL_LANGUAGES_ENABLED is on; English otherwise. */
function guestEmailTexts(booking: BookingLifecycleEmailInput["booking"]): GuestEmailTexts {
  const language = guestEmailLanguage(booking);
  return language ? GUEST_EMAIL_TEXTS[language] : EN;
}

/** The saved page language the guest's emails use, or null for English. */
function guestEmailLanguage(
  booking: BookingLifecycleEmailInput["booking"],
): BookingPageLanguage | null {
  const language = record(booking.bookingMetadata)["pageLanguage"];
  return process.env["GUEST_EMAIL_LANGUAGES_ENABLED"] === "true" &&
    isBookingPageLanguage(language) &&
    language !== "en"
    ? language
    : null;
}

function emailCopy(input: BookingLifecycleEmailInput) {
  const { booking } = input;
  const name = booking.guestName?.trim() || "there";
  const property = booking.propertyName || "our property";
  const extras = input.extras;
  if (extras && input.kind === "host_extras_requested")
    return {
      template: "booking_host_extras_requested",
      subject: `Extras requested - ${booking.bookingReference}`,
      text: [
        `${booking.guestName?.trim() || "Your guest"} asks for extras for their stay at ${property}, ${stayDate(booking.checkIn)} to ${stayDate(booking.checkOut)}:`,
        extrasList(extras),
        ...hostRoomLine(booking),
        `To charge at check-in: ${minorMoney(extras.totalMinor, extras.currency)}`,
        "Accept or decline them on the booking in your PMS. Accepting doesn't change the booking's total: charge them at check-in.",
        `Booking reference: ${booking.bookingReference}`,
      ].join("\n\n"),
    };
  // VAY-2707: every guest email below speaks the saved page language; hotel emails stay English.
  const texts = guestEmailTexts(booking);
  const hi = texts.greeting(booking.guestName?.trim() || null);
  const hotel = booking.propertyName || null;
  const reference = texts.line(texts.labels.reference, booking.bookingReference);
  const due = texts.line(
    texts.pending.amountDue,
    money(booking.balanceAmount ?? booking.totalAmount, booking.currency, texts.dates),
  );
  const deadline = texts.line(
    texts.pending.deadline,
    deadlineText(input.paymentDeadlineAt, booking.propertyTimeZone, texts),
  );
  if (extras && input.kind === "extras_accepted")
    return {
      template: "booking_extras_accepted",
      subject: texts.extrasConfirmed.subject(booking.bookingReference),
      text: [
        hi,
        texts.extrasConfirmed.lead(hotel),
        extrasList(extras, texts),
        texts.extrasConfirmed.payAtHotel(
          minorMoney(extras.totalMinor, extras.currency, texts.dates),
        ),
        reference,
      ].join("\n\n"),
    };
  if (extras && input.kind === "extras_declined")
    return {
      template: "booking_extras_declined",
      subject: texts.extrasDeclined.subject(booking.bookingReference),
      text: [
        hi,
        texts.extrasDeclined.lead(
          hotel,
          extras.items.map((item) => item.name).join(", "),
          extras.items.length,
        ),
        ...(input.guestMessage ? [messageFromUs(input.guestMessage, texts)] : []),
        reference,
      ].join("\n\n"),
    };
  if (input.kind === "reserved_pending_payment" && manualPricingPayment(booking)) {
    // Booking-page bank transfer or PayPal (VAY-2139); the bank details are added when sent.
    const paypal = booking.paymentMethod === "paypal";
    const paypalEmail = paypal
      ? text(record(record(booking.bookingMetadata)["paymentInstructions"])["paypalEmail"])
      : null;
    return {
      template: "booking_reserved_pending_payment",
      subject: texts.pending.subject(booking.bookingReference),
      text: [
        hi,
        (paypal ? texts.pending.leadPaypal : texts.pending.leadBank)(hotel),
        due,
        ...(paypalEmail ? [texts.pending.paypalTo(paypalEmail)] : []),
        deadline,
        texts.line(texts.pending.addReference, booking.bookingReference),
        texts.pending.confirmsOnArrival,
      ].join("\n\n"),
    };
  }
  if (input.kind === "payment_reminder") {
    // VAY-2348: one reminder a day before a booking-page bank transfer's deadline; the bank
    // details are added when sent.
    return {
      template: "booking_payment_reminder",
      subject: texts.reminder.subject(booking.bookingReference),
      text: [
        hi,
        texts.reminder.lead(hotel),
        due,
        deadline,
        texts.line(texts.pending.addReference, booking.bookingReference),
        texts.reminder.makeSure,
        texts.reminder.contactIfLate(hotel),
      ].join("\n\n"),
    };
  }
  if (input.kind === "reserved_pending_payment") {
    return {
      template: "booking_reserved_pending_payment",
      subject: texts.pending.subject(booking.bookingReference),
      text: [hi, texts.pending.leadBank(hotel), due, deadline, reference].join("\n\n"),
    };
  }
  // VAY-2707: the guest's request emails speak the saved page language too.
  if (input.kind === "request_received") {
    return {
      template: "booking_request_received",
      subject: texts.requestReceived.subject(booking.bookingReference),
      text: [
        texts.greeting(booking.guestName?.trim() || null),
        texts.requestReceived.lead(booking.propertyName || null),
        texts.stay(stayDate(booking.checkIn, texts.dates), stayDate(booking.checkOut, texts.dates)),
        texts.requestReceived.next,
        texts.line(texts.labels.reference, booking.bookingReference),
      ].join("\n\n"),
    };
  }
  if (input.kind === "booking_accepted") {
    return {
      template: "booking_accepted",
      subject: texts.requestAccepted.subject(booking.bookingReference),
      text: [
        texts.greeting(booking.guestName?.trim() || null),
        `${texts.requestAccepted.lead(booking.propertyName || null)} ${texts.requestAccepted.confirmedNow}`,
        texts.stay(stayDate(booking.checkIn, texts.dates), stayDate(booking.checkOut, texts.dates)),
        ...confirmationDetails(booking, texts),
        ...cancellationDetails(booking, input.occurredAt, texts),
        ...whereYoullStay(booking, texts),
        texts.line(texts.labels.reference, booking.bookingReference),
        texts.closing,
      ].join("\n\n"),
    };
  }
  if (input.kind === "booking_updated") {
    return {
      template: "booking_updated",
      subject: texts.updated.subject(booking.bookingReference),
      text: [
        texts.greeting(booking.guestName?.trim() || null),
        texts.updated.lead(booking.propertyName || null),
        texts.stay(stayDate(booking.checkIn, texts.dates), stayDate(booking.checkOut, texts.dates)),
        ...confirmationDetails(booking, texts),
        ...whereYoullStay(booking, texts),
        ...(input.guestMessage ? [messageFromUs(input.guestMessage, texts)] : []),
        texts.line(texts.labels.reference, booking.bookingReference),
      ].join("\n\n"),
    };
  }
  if (input.kind === "booking_rejected") {
    return {
      template: "booking_rejected",
      subject: texts.declined.subject(booking.bookingReference),
      text: [
        hi,
        // Decision 310: a card request's hold is released on decline (`declinedCardSubtitle`).
        booking.paymentMethod === "card"
          ? `${texts.declined.lead(hotel)} ${texts.declined.cardHoldReleased}`
          : texts.declined.lead(hotel),
        ...(input.guestMessage ? [messageFromUs(input.guestMessage, texts)] : []),
        reference,
      ].join("\n\n"),
    };
  }
  if (input.kind === "booking_canceled") {
    const message = input.guestMessage?.replace(/\r\n?/g, "\n").trim();
    const byGuest = input.transition?.reason === "guest_cancellation";
    return {
      template: "booking_canceled",
      subject: texts.canceled.subject(booking.bookingReference),
      text: [
        texts.greeting(booking.guestName?.trim() || null),
        (byGuest ? texts.canceled.byGuest : texts.canceled.byHotel)(booking.propertyName || null),
        ...(byGuest && input.cancellationMoney
          ? [guestRefundText(input.cancellationMoney, texts)]
          : []),
        ...(message ? [messageFromUs(message, texts)] : []),
        texts.stay(stayDate(booking.checkIn, texts.dates), stayDate(booking.checkOut, texts.dates)),
        texts.line(texts.labels.reference, booking.bookingReference),
      ].join("\n\n"),
    };
  }
  if (input.kind === "booking_expired") {
    return {
      template: "booking_expired",
      subject: texts.expired.subject(booking.bookingReference),
      text: [
        hi,
        texts.expired.lead(hotel),
        ...(manualPricingPayment(booking) ? [texts.expired.noPayment] : []),
        texts.expired.nothingCharged,
        ...(manualPricingPayment(booking) ? [texts.expired.alreadySent(hotel)] : []),
        reference,
      ].join("\n\n"),
    };
  }
  if (input.kind === "host_payment_pending") {
    return {
      template: "booking_host_payment_pending",
      subject: `New booking waiting for payment - ${booking.bookingReference}`,
      text: [
        `A guest booked and will pay by ${booking.paymentMethod === "paypal" ? "PayPal" : "bank transfer"}. The rooms are held until the payment deadline.`,
        `Guest: ${name}`,
        `Stay: ${stayDate(booking.checkIn)} to ${stayDate(booking.checkOut)}`,
        ...hostRoomLine(booking),
        ...hostPerkLine(booking),
        `Total: ${money(booking.totalAmount, booking.currency)}`,
        `Payment deadline: ${deadlineText(input.paymentDeadlineAt, booking.propertyTimeZone)}`,
        "When the money arrives, mark the payment as received in your PMS. If it doesn't arrive by the deadline, the booking expires and the rooms become available again.",
        `Booking reference: ${booking.bookingReference}`,
      ].join("\n\n"),
    };
  }
  if (input.kind === "host_payment_expired") {
    return {
      template: "booking_host_payment_expired",
      subject: `Booking expired without payment - ${booking.bookingReference}`,
      text: [
        "A booking expired because its payment didn't arrive by the deadline. The rooms are available again.",
        `Guest: ${name}`,
        `Stay: ${stayDate(booking.checkIn)} to ${stayDate(booking.checkOut)}`,
        ...hostRoomLine(booking),
        `Total: ${money(booking.totalAmount, booking.currency)}`,
        "If the guest's payment arrives after all, refund it or make a new booking for them.",
        `Booking reference: ${booking.bookingReference}`,
      ].join("\n\n"),
    };
  }
  if (input.kind === "host_booking_canceled") {
    return {
      template: "booking_host_booking_canceled",
      subject: `Booking canceled by the guest - ${booking.bookingReference}`,
      text: [
        "A guest canceled their booking on your booking page. The rooms are available again.",
        `Guest: ${name}`,
        `Stay: ${stayDate(booking.checkIn)} to ${stayDate(booking.checkOut)}`,
        ...hostRoomLine(booking),
        `Total: ${money(booking.totalAmount, booking.currency)}`,
        ...(input.cancellationMoney ? hostRefundLines(input.cancellationMoney) : []),
        `Booking reference: ${booking.bookingReference}`,
      ].join("\n\n"),
    };
  }
  if (input.kind === "host_request_expired") {
    return {
      template: "booking_host_request_expired",
      subject: `Booking request expired - ${booking.bookingReference}`,
      text: [
        "A booking request expired before it was accepted. The rooms are available again.",
        `Guest: ${name}`,
        `Stay: ${stayDate(booking.checkIn)} to ${stayDate(booking.checkOut)}`,
        ...hostRoomLine(booking),
        `Total: ${money(booking.totalAmount, booking.currency)}`,
        `Booking reference: ${booking.bookingReference}`,
      ].join("\n\n"),
    };
  }
  if (input.kind === "host_new_booking" || input.kind === "host_review_required") {
    const reviewRequired = input.kind === "host_review_required";
    // VAY-2099: the hotel has until the request's deadline to answer; after it the request expires.
    // Older target bookings carry only the expiry the pending-booking sweep reads.
    const metadata = record(booking.bookingMetadata);
    const deadline = text(metadata["hostResponseDeadlineAt"]) ?? text(metadata["pendingExpiresAt"]);
    const answerBy = deadline && Number.isFinite(Date.parse(deadline)) ? deadline : null;
    return {
      template: reviewRequired ? "booking_host_review_required" : "booking_host_new_booking",
      subject: reviewRequired
        ? `Booking request requires review - ${booking.bookingReference}`
        : `New confirmed booking - ${booking.bookingReference}`,
      text: [
        reviewRequired ? "A new booking request requires review." : "A new booking is confirmed.",
        // VAY-2099: the PMS link opens under the property selected there; name the right one.
        ...(reviewRequired && booking.propertyName ? [`Property: ${booking.propertyName}`] : []),
        `Guest: ${name}`,
        `Stay: ${stayDate(booking.checkIn)} to ${stayDate(booking.checkOut)}`,
        ...hostRoomLine(booking),
        ...hostPerkLine(booking),
        `Total: ${money(booking.totalAmount, booking.currency)}`,
        `Booking reference: ${booking.bookingReference}`,
        ...(reviewRequired
          ? [
              answerBy
                ? `Accept or reject it in your PMS by ${deadlineText(answerBy, booking.propertyTimeZone)}. If you don't answer by then, the request expires and the rooms are released.`
                : "Accept or reject it in your PMS.",
            ]
          : []),
      ].join("\n\n"),
    };
  }
  return {
    template: "booking_final_confirmation",
    subject: texts.subject(booking.bookingReference),
    text: [
      texts.greeting(booking.guestName?.trim() || null),
      texts.confirmed(booking.propertyName || null),
      texts.stay(stayDate(booking.checkIn, texts.dates), stayDate(booking.checkOut, texts.dates)),
      ...confirmationDetails(booking, texts),
      ...cancellationDetails(booking, input.occurredAt, texts),
      ...whereYoullStay(booking, texts),
      texts.line(texts.labels.reference, booking.bookingReference),
      texts.closing,
    ].join("\n\n"),
  };
}

/** VAY-2651: the booked rooms in the hotel's emails, right after the stay: "Room: Villa Sunset", or "Rooms: 2 ×
 * Deluxe Double, Villa Sunset" with a count only above 1. Without the booked room types (an email queued before
 * them, or a type since deleted), what was booked by name, else nothing. Guest emails keep "Accommodation". */
function hostRoomLine(
  booking: Pick<
    BookingLifecycleEmailInput["booking"],
    "bookedRooms" | "accommodation" | "roomCount"
  >,
): string[] {
  const rooms = (booking.bookedRooms ?? []).flatMap((room) => {
    const name = typeof room.name === "string" ? room.name.trim() : "";
    const count = Number.isInteger(room.count) && (room.count ?? 0) > 0 ? room.count! : 1;
    return name ? [{ name, count }] : [];
  });
  if (rooms.length === 0) {
    const booked = booking.accommodation?.trim();
    return booked ? [`${(booking.roomCount ?? 1) > 1 ? "Rooms" : "Room"}: ${booked}`] : [];
  }
  const total = rooms.reduce((sum, room) => sum + room.count, 0);
  const names = rooms.map((room) => (room.count > 1 ? `${room.count} × ${room.name}` : room.name));
  return [`${total > 1 ? "Rooms" : "Room"}: ${names.join(", ")}`];
}

/** VAY-2545: the perk of the Concierge offer the booking came from, on one line; null without. */
function conciergePerk(booking: Pick<BookingLifecycleEmailInput["booking"], "bookingMetadata">) {
  const perk = record(record(booking.bookingMetadata)["conciergeOffer"])["perk"];
  return typeof perk === "string" && perk.trim() ? perk.replace(/\s+/g, " ").trim() : null;
}

/** The hotel gives the perk, so its new-booking emails name it (decision 272, 4A). */
function hostPerkLine(booking: Pick<BookingLifecycleEmailInput["booking"], "bookingMetadata">) {
  const perk = conciergePerk(booking);
  return perk ? [`Concierge offer perk: ${perk} (no charge)`] : [];
}

function confirmationDetails(booking: BookingLifecycleEmailInput["booking"], texts = EN): string[] {
  const { labels, line } = texts;
  const total = Math.round(Number(booking.totalAmount) * 100),
    balance = Math.round(Number(booking.balanceAmount) * 100);
  // VAY-2205: a card deposit was paid when booking; the rest is due at the hotel.
  const deposit = booking.paymentMethod === "card" && balance > 0 && balance < total;
  const perk = conciergePerk(booking);
  return [
    line(labels.total, money(booking.totalAmount, booking.currency, texts.dates)),
    ...(deposit
      ? [
          line(labels.paidByCard, money((total - balance) / 100, booking.currency, texts.dates)),
          line(labels.dueAtHotel, money(booking.balanceAmount, booking.currency, texts.dates)),
        ]
      : [line(labels.balance, money(booking.balanceAmount, booking.currency, texts.dates))]),
    // The booking page's words, in guest and hotel emails alike (VAY-2195); PMS screens keep the
    // shared label.
    line(labels.paymentMethod, texts.payment[paymentMethodLabelKey(booking.paymentMethod)]),
    ...(booking.adults == null
      ? []
      : [line(labels.guests, texts.party(booking.adults, booking.children ?? 0))]),
    ...(booking.roomCount == null ? [] : [line(labels.rooms, String(booking.roomCount))]),
    ...(booking.accommodation ? [line(labels.accommodation, booking.accommodation)] : []),
    // VAY-2545: the Concierge offer's perk, free (decision 272, 3A).
    ...(perk ? [line(labels.withOffer, perk)] : []),
    line(labels.addons, bookedAddonsText(booking.addonLines, texts.dates) ?? texts.noAddons),
    ...(booking.specialRequests ? [line(labels.specialRequests, booking.specialRequests)] : []),
  ];
}

/** A message the hotel wrote to the guest, under its label, as typed. */
function messageFromUs(message: string, texts: GuestEmailTexts): string {
  return `${texts.line(texts.messageFromUs, "").trimEnd()}\n${message}`;
}

/** The cancel preview's line (booking-web `myBooking`, in `texts.refundLine`), from the same amounts
 * (MyBookingPageClient), so the guest's cancellation email says what the preview said (VAY-2476). */
function guestRefundText(m: BookingCancellationMoney, texts: GuestEmailTexts): string {
  const REFUND_LINE_TEXT = texts.refundLine;
  const paid = BigInt(m.paidMinor),
    refund = BigInt(m.refundMinor);
  const amount = (minor: string) => minorMoney(minor, m.currency, texts.dates);
  if (paid === 0n)
    return BigInt(m.feeMinor) === 0n
      ? REFUND_LINE_TEXT.noPaymentToRefund
      : REFUND_LINE_TEXT.unpaidCancellationFee.replace("{amount}", () => amount(m.feeMinor));
  if (refund >= paid)
    return REFUND_LINE_TEXT.fullRefund.replace("{amount}", () => amount(m.refundMinor));
  if (refund === 0n) return REFUND_LINE_TEXT.noRefund;
  // A part refund never reads 0% or 100% (VAY-2205).
  const percentage = Math.min(99, Math.max(1, Math.round((Number(refund) / Number(paid)) * 100)));
  return REFUND_LINE_TEXT.partialRefund
    .replace("{amount}", () => amount(m.refundMinor))
    .replace("{percentage}", String(percentage));
}

/** The hotel's side of the same cancel: what the card paid, what goes back and what it keeps. */
function hostRefundLines(m: BookingCancellationMoney): string[] {
  const paid = BigInt(m.paidMinor),
    refund = BigInt(m.refundMinor);
  const amount = (minor: bigint | string) => minorMoney(String(minor), m.currency);
  if (paid === 0n)
    return BigInt(m.feeMinor) === 0n
      ? ["Nothing was paid online, so there is nothing to refund."]
      : [
          `Nothing was paid online. Under the booking's terms you may charge a cancellation fee of ${amount(m.feeMinor)}.`,
        ];
  return [
    `Paid by card: ${amount(paid)}`,
    `Refund to the guest's card: ${amount(refund)}`,
    ...(paid > refund ? [`You keep: ${amount(paid - refund)}`] : []),
  ];
}

/** VAY-2392: the confirmed stay's cancellation as its confirmation page words it, judged on the hotel's date when
 * the email is written. Nothing without trusted pricing terms. */
function cancellationDetails(
  booking: BookingLifecycleEmailInput["booking"],
  occurredAt: string,
  texts = EN,
): string[] {
  const stay = booking.cancellation;
  const at = new Date(occurredAt);
  if (!stay || !Number.isFinite(at.getTime())) return [];
  const line = cancellationLine(
    bookedPolicyBlocks(stay, {
      today: localDate(stay.timeZone, at),
      request: false,
      card: false,
      bankTransfer: false,
    }),
  );
  // Replacer functions, so a "$" in a room name stays as written.
  const parts = line
    ? [line.lead, ...line.rest].map((part) =>
        texts.cancelLine[part.key]
          ?.replace("{date}", () => (part.date ? stayDate(part.date, texts.dates) : ""))
          .replace("{days}", () => texts.days(part.days ?? 0))
          .replace("{amount}", () =>
            part.amountMinor ? minorMoney(part.amountMinor, stay.currency, texts.dates) : "",
          )
          .replace("{rooms}", () => part.rooms?.filter(Boolean).join(", ") || texts.room),
      )
    : [];
  return parts.length && parts.every(Boolean)
    ? [texts.line(texts.labels.cancellation, parts.join(" "))]
    : [];
}

/** "Where you'll stay" (VAY-2322), for the guest once the stay is confirmed, as on the approved Paper board: the
 * property's full address, arrival directions and a Google Maps link for its rooms, and the own address and
 * link of rooms elsewhere, one paragraph per place. Exact even where the booking page shows only an area (D7).
 * Nothing it can't place: a room elsewhere with nothing saved, or a property without an address or pin. */
function whereYoullStay(booking: BookingLifecycleEmailInput["booking"], texts = EN): string[] {
  const places = stayPlaces(booking.propertyLocation ?? null, booking.bookedRooms ?? []).map(
    (place) => {
      if (place.kind === "property") {
        const address = [
          place.streetAddress,
          place.area,
          [place.postalCode, place.city].filter(Boolean).join(" "),
          countryName(place.countryCode, texts),
        ]
          .filter(Boolean)
          .join(", ");
        return [
          [booking.propertyName || texts.theProperty, place.rooms.join(", ")]
            .filter(Boolean)
            .join(" · "),
          address,
          ...(place.arrivalDirections
            ? [texts.line(texts.labels.arrivalDirections, place.arrivalDirections)]
            : []),
          mapsLine(place.pin, place.streetAddress || place.city ? address : null, texts),
        ]
          .filter(Boolean)
          .join("\n");
      }
      return [
        place.rooms.join(", "),
        place.address,
        ...(place.approximate
          ? [`${texts.area(place.area)} ${place.address ? texts.exactAddress : texts.exactSpot}`]
          : []),
        mapsLine(place.pin, place.address, texts),
      ]
        .filter(Boolean)
        .join("\n");
    },
  );
  return places.length > 0
    ? [`${texts.line(texts.labels.where, "").trimEnd()}\n${places.join("\n\n")}`]
    : [];
}

/** Google Maps directions to the pin, or to the address without one (as the booking page's Directions). */
function mapsLine(
  pin: MapPin | null,
  address: string | null,
  texts: GuestEmailTexts,
): string | null {
  const destination = pin
    ? `${pin.latitude},${pin.longitude}`
    : address
      ? encodeURIComponent(address)
      : null;
  return destination
    ? texts.line(
        texts.labels.maps,
        `https://www.google.com/maps/dir/?api=1&destination=${destination}`,
      )
    : null;
}

function countryName(code: string | null, texts: GuestEmailTexts): string | null {
  if (!code?.trim()) return null;
  try {
    // The language alone, as English country names were always written ("en", not "en-GB").
    const language = texts.dates.slice(0, 2);
    return (
      new Intl.DisplayNames([language], { type: "region" }).of(code.trim().toUpperCase()) ?? code
    );
  } catch {
    return code;
  }
}

function notificationsForTransition(
  transition: BookingLifecycleTransition,
  booking: BookingNotificationSnapshot,
): Array<{ kind: BookingLifecycleEmailKind; role: BookingNotificationRecipientRole }> {
  // VAY-2348: the reminder a day before a booking-page bank transfer's deadline.
  if (transition.eventType === "guest_booking.payment_reminder")
    return manualPricingPayment(booking) && booking.paymentMethod === "bank_transfer"
      ? [{ kind: "payment_reminder", role: "guest" }]
      : [];
  if (transition.eventType === "guest_booking.created") {
    // VAY-2492: the hotel made the booking in the PMS calendar, so only the guest hears of it.
    if (transition.reason === PMS_MANUAL_BOOKING_CREATED_REASON)
      return transition.toStatus === "confirmed"
        ? [{ kind: "final_confirmation", role: "guest" }]
        : [];
    if (transition.toStatus === "confirmed") {
      return [
        { kind: "final_confirmation", role: "guest" },
        { kind: "host_new_booking", role: "host" },
      ];
    }
    // Pricing-v2 bank transfer or PayPal: the guest pays the hotel, which confirms the payment.
    if (transition.toStatus === "pending_payment" && manualPricingPayment(booking)) {
      return [
        { kind: "reserved_pending_payment", role: "guest" },
        { kind: "host_payment_pending", role: "host" },
      ];
    }
    const metadata = record(booking.bookingMetadata);
    const acceptanceMode = text(metadata["acceptanceMode"] ?? metadata["bookingAcceptanceMode"]);
    if (
      transition.toStatus === "pending_review" ||
      (transition.toStatus === "pending_payment" &&
        (acceptanceMode === "request" || booking.paymentMethod === "bank_transfer"))
    ) {
      return [
        { kind: "request_received", role: "guest" },
        { kind: "host_review_required", role: "host" },
      ];
    }
    return [];
  }
  if (transition.eventType === "guest_booking.payment_authorized") {
    const metadata = record(booking.bookingMetadata);
    const acceptanceMode = text(metadata["acceptanceMode"] ?? metadata["bookingAcceptanceMode"]);
    if (
      transition.toStatus === "pending_review" ||
      (transition.toStatus === "pending_payment" && acceptanceMode === "request")
    ) {
      return [
        { kind: "request_received", role: "guest" },
        { kind: "host_review_required", role: "host" },
      ];
    }
    return [];
  }
  if (transition.eventType === "guest_booking.payment_received") {
    if (
      transition.fromStatus === "confirmed" &&
      ["pay_at_property", "cash"].includes(booking.paymentMethod ?? "")
    ) {
      return [];
    }
    return [
      { kind: "final_confirmation", role: "guest" },
      { kind: "host_new_booking", role: "host" },
    ];
  }
  if (transition.eventType === "guest_booking.accepted") {
    return [
      {
        kind:
          booking.paymentMethod === "bank_transfer"
            ? "reserved_pending_payment"
            : "booking_accepted",
        role: "guest",
      },
    ];
  }
  if (transition.eventType === "guest_booking.host_dates_updated")
    return [{ kind: "booking_updated", role: "guest" }];
  if (["guest_booking.rejected", "guest_booking.declined"].includes(transition.eventType)) {
    return [{ kind: "booking_rejected", role: "guest" }];
  }
  if (
    transition.eventType === "guest_booking.expired" ||
    (transition.eventType === "guest_booking.canceled" &&
      transition.reason === "accepted_payment_expired")
  ) {
    const metadata = record(booking.bookingMetadata);
    const acceptanceMode = text(metadata["acceptanceMode"] ?? metadata["bookingAcceptanceMode"]);
    // The payment did not arrive; tell the hotel the rooms are free again.
    if (transition.eventType === "guest_booking.expired" && manualPricingPayment(booking))
      return [
        { kind: "booking_expired", role: "guest" },
        { kind: "host_payment_expired", role: "host" },
      ];
    // The hotel let a request lapse; tell it the rooms are free again.
    return transition.eventType === "guest_booking.expired" && acceptanceMode === "request"
      ? [
          { kind: "booking_expired", role: "guest" },
          { kind: "host_request_expired", role: "host" },
        ]
      : [{ kind: "booking_expired", role: "guest" }];
  }
  // VAY-2476: the guest cancelled on the booking page; the hotel hears of it too.
  if (
    transition.eventType === "guest_booking.canceled" &&
    transition.reason === "guest_cancellation"
  )
    return [
      { kind: "booking_canceled", role: "guest" },
      { kind: "host_booking_canceled", role: "host" },
    ];
  if (
    transition.eventType === "guest_booking.canceled" &&
    (transition.reason === "property_cancellation" || transition.reason === "guest_request")
  ) {
    return [{ kind: "booking_canceled", role: "guest" }];
  }
  return [];
}

function legacyTransition(kind: BookingLifecycleEmailKind): BookingLifecycleTransition {
  if (kind === "reserved_pending_payment" || kind === "booking_accepted") {
    return {
      eventType: "guest_booking.accepted",
      fromStatus: "pending_payment",
      toStatus: "confirmed",
    };
  }
  if (kind === "request_received" || kind === "host_review_required") {
    return { eventType: "guest_booking.created", fromStatus: null, toStatus: "pending_payment" };
  }
  if (kind === "booking_rejected") {
    return {
      eventType: "guest_booking.rejected",
      fromStatus: "pending_payment",
      toStatus: "declined",
    };
  }
  if (kind === "booking_expired" || kind === "host_request_expired") {
    return {
      eventType: "guest_booking.expired",
      fromStatus: "pending_payment",
      toStatus: "expired",
    };
  }
  if (kind === "host_new_booking") {
    return { eventType: "guest_booking.created", fromStatus: null, toStatus: "confirmed" };
  }
  if (kind === "payment_reminder") {
    return {
      eventType: "guest_booking.payment_reminder",
      fromStatus: "pending_payment",
      toStatus: "pending_payment",
    };
  }
  return {
    eventType: "guest_booking.payment_received",
    fromStatus: "pending_payment",
    toStatus: "confirmed",
  };
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** "- Airport transfer: 25.00 USD", one line per extra; with the guest's words, in their language's style. */
function extrasList(
  extras: NonNullable<BookingLifecycleEmailInput["extras"]>,
  texts?: GuestEmailTexts,
): string {
  const line = texts?.line ?? ((label: string, value: string) => `${label}: ${value}`);
  return extras.items
    .map(
      (item) => `- ${line(item.name, minorMoney(item.amountMinor, extras.currency, texts?.dates))}`,
    )
    .join("\n");
}

function minorMoney(minor: string, currency: string, locale?: string): string {
  const scale = pricingCurrencyScale(currency) ?? 2;
  return money(Number(minor) / 10 ** scale, currency, locale);
}

/** "600.00 EUR"; with a language (the guest's confirmation details, VAY-2680), in its own style and without
 * empty cents: "4,500,000 IDR", "4.500.000 IDR", "126,50 EUR". */
function money(
  value: string | number | null | undefined,
  currency: string | null | undefined,
  locale?: string,
): string {
  const amount = Number.isFinite(Number(value)) ? Number(value) : 0;
  const code = currency || "EUR";
  if (!locale) return `${amount.toFixed(2)} ${code}`;
  const scale = pricingCurrencyScale(code) ?? 2;
  const digits = Number.isInteger(amount) ? 0 : scale;
  return `${new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: scale }).format(amount)} ${code}`;
}

/** Pricing-v2 bookings paid by bank transfer or PayPal to the hotel (VAY-2139). */
function manualPricingPayment(booking: {
  paymentMethod?: string | null;
  bookingMetadata?: unknown;
}) {
  return (
    record(booking.bookingMetadata)["targetSource"] === "pricing_quote_draft" &&
    ["bank_transfer", "paypal"].includes(booking.paymentMethod ?? "")
  );
}

/** "Tue, 10 Nov 2026, 12:00 CET": 24-hour, in the hotel's time zone (UTC when it isn't known), in the email's
 * language. */
function deadlineText(
  value: string | null | undefined,
  timeZone?: string | null,
  texts: GuestEmailTexts = EN,
): string {
  const at = value ? new Date(value) : null;
  if (!at || !Number.isFinite(at.getTime())) return texts.deadlineSoon;
  const format = (zone: string) =>
    new Intl.DateTimeFormat(texts.dates, {
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZone: zone,
      timeZoneName: "short",
    }).format(at);
  try {
    return format(timeZone || "UTC");
  } catch {
    return format("UTC");
  }
}

/** "Fri, 13 Nov 2026" for a stay date: the hotel's calendar day. */
function stayDate(value: string | Date, locale = EN.dates): string {
  const day = value instanceof Date ? value.toISOString().slice(0, 10) : value.slice(0, 10);
  const at = new Date(`${day}T00:00:00Z`);
  return Number.isFinite(at.getTime())
    ? at.toLocaleDateString(locale, {
        weekday: "short",
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      })
    : day;
}

export function normalizeEmail(value: string | null | undefined): string | null {
  const email = value?.trim().toLowerCase() ?? "";
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
