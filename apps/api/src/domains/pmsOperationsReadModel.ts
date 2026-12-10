import {
  bookedMealDescription,
  projectBookingRoomSelection,
} from "./bookingRoomSelectionProjection.js";
import type { PropertyPlanReadModel } from "@vayada/domain-finance";
import { parseFlexibleCancellationTerms, type FlexibleCancellationTerms } from "@vayada/domain-pms";
import type { BookedCancellationOutcome } from "@vayada/domain-booking";
import pg from "pg";
import { bookedAddonQuantitySql } from "./bookedAddonLines.js";

import {
  BOOKING_HAS_EVER_BEEN_ACCEPTED_SQL,
  guestContactForPropertyPlan,
  HIDDEN_GUEST_CONTACT,
} from "./bookingGuestContactAccess.js";
import { AI_BOOKING_CHANGE_EVENT } from "./aiBookingChangeMark.js";
import { readPropertyPlan } from "./propertyPlanReadModel.js";
import { readPublishedRatePlans, type PublishedRatePlan } from "./pmsPricingReadModel.js";

export type PmsDecimalAmount = string;
export type PmsCurrencyCode = string;
export type PmsDate = string;
export type PmsUtcDateTime = string;
export type PmsJsonScalar = string | number | boolean | null;
export type PmsJsonValue = PmsJsonScalar | PmsJsonValue[] | { [key: string]: PmsJsonValue };
export type PmsJsonRecord = Record<string, PmsJsonValue>;

export type PmsMoney = {
  amountDecimal: PmsDecimalAmount;
  currency: PmsCurrencyCode;
};

export type PmsRoomStatus = "available" | "maintenance" | "out_of_order" | "retired";

export type PmsRoom = {
  roomId: string;
  roomTypeId: string;
  roomNumber: string;
  floor: string | null;
  status: PmsRoomStatus;
  sortOrder: number;
  metadata: PmsJsonRecord;
};

export type PmsRatePlan = {
  ratePlanId: string;
  pricingContractVersion?: string | null;
  code: string;
  name: string;
  rateType: "flexible" | "non_refundable" | "package" | "manual";
  mealPlan: string | null;
  baseRate: PmsMoney;
  cancellationPolicySnapshot?: PmsJsonRecord;
  active: boolean;
};

export type PmsRateRulesSummary = {
  minStayNights: number | null;
  maxStayNights: number | null;
  closedToArrival: boolean;
  closedToDeparture: boolean;
  activeRuleCount: number;
};

export type PmsRoomTypeMedia = {
  mediaObjectId?: string;
  url: string;
  altText?: string | null;
};

export type PmsRoomType = {
  roomTypeId: string;
  version: string;
  name: string;
  description: string;
  category: string | null;
  occupancyLimits: Record<string, number>;
  attributes: PmsJsonRecord;
  amenities: string[];
  media: PmsRoomTypeMedia[];
  roomMediaRevision?: number;
  /** Expected by the room amenities command; edits send the revision they loaded. */
  roomAmenitiesRevision?: number;
  baseRate: PmsMoney;
  active: boolean;
  sortOrder: number;
  ratePlans: PmsRatePlan[];
  rateRulesSummary: PmsRateRulesSummary;
  roomCount: number;
};

export type PmsSourceFreshness = PmsJsonRecord;

export type PmsRoomBlockStatus = "active" | "released" | "expired";
export type PmsRoomBlockKind = "manual" | "linked_booking" | "linked_manual_block";

export type PmsRoomBlockSummary = {
  blockId: string;
  version: string;
  roomTypeId: string;
  roomId: string | null;
  startsOn: PmsDate;
  endsOn: PmsDate;
  blockedCount: number;
  reason: string;
  status: PmsRoomBlockStatus;
  kind?: PmsRoomBlockKind;
  sourceRoomTypeId?: string | null;
  sourceRoomTypeName?: string | null;
  sourceSummary?: string | null;
  protected?: boolean;
};

export type PmsLinkedInventoryGroup = {
  groupId: string;
  name: string;
  revision: number;
  memberRoomTypeIds: string[];
};

export type PmsCalendarStatus = "open" | "closed" | "limited";

export type PmsCalendarDay = {
  stayDate: PmsDate;
  roomTypeId: string;
  totalCount: number;
  assignedCount: number;
  occupiedCount: number;
  blockedCount: number;
  availableCount: number;
  status: PmsCalendarStatus;
  blocks: PmsRoomBlockSummary[];
  assignmentRefs: string[];
  sourceFreshness: PmsSourceFreshness;
};

export type PmsReservationSource = "direct_booking" | "channel" | "manual" | "migration";

// prettier-ignore
export type PmsOperationalAssignmentStatus =
  | "pending"
  | "assigned"
  | "checked_in"
  | "in_house"
  | "checked_out"
  | "canceled"
  | "released";

// prettier-ignore
export type PmsExpectedPaymentMethod =
  | "unknown"
  | "pay_at_property"
  | "bank_transfer"
  | "manual_card"
  | "cash"
  | "other";

export type PmsOperationalNight = {
  serviceDate: PmsDate;
  applied: PmsMoney | null;
  evidenceQuality: "exact" | "inferred" | "missing";
};

export type PmsBookedCancellation =
  | { kind: "non_refundable" }
  | { kind: "flexible"; terms: FlexibleCancellationTerms };

export type PmsOperationalAssignment = {
  assignmentId: string;
  roomTypeId: string;
  ratePlanId: string | null;
  /** Published pricing-v2 offer the stay was priced from (manual or booking-engine stays). */
  pricingOfferId?: string | null;
  /** Child ages recorded for the stay, when known; offers price children by age. */
  childAgesAtCheckIn?: number[] | null;
  /** Cancellation terms the stay was booked on: a manual stay's offer at the stored publication,
   * or a booking-engine stay's offer in its stored quote acceptance. */
  bookedCancellation?: PmsBookedCancellation | null;
  roomId: string | null;
  roomNumber: string | null;
  position: number;
  assignmentStatus: PmsOperationalAssignmentStatus;
  channel: string;
  assignedAt: PmsUtcDateTime | null;
  /** The room line's last change, to the millisecond: what the assignments PATCH takes as
   * expectedVersion, so a move asked for earlier is refused once the line changed (VAY-2525). */
  version?: PmsUtcDateTime;
  stay?: { checkIn: PmsDate; checkOut: PmsDate; adults: number; children: number };
  nightly?: PmsOperationalNight[];
};

export type PmsOperationalReservation = {
  guestBookingId: string;
  bookingReference: string;
  status: string;
  source: PmsReservationSource;
  stay: { checkIn: PmsDate; checkOut: PmsDate; adults: number; children: number };
  primaryGuest: {
    displayName: string;
    email: string | null;
    phone: string | null;
    countryCode: string | null;
    specialRequests: string | null;
  };
  addOns: Array<{
    selectionId: string;
    addonId: string;
    name: string;
    quantity: number;
    /** VAY-2391: the days this line is for; none for an extra without a day. */
    serviceDates: PmsDate[];
  }>;
  assignments: PmsOperationalAssignment[];
  checkin: { completedAt: PmsUtcDateTime | null; pendingFlags: string[] };
  checkout: { completedAt: PmsUtcDateTime | null; pendingFlags: string[] };
  privateNoteCount: number;
  additionalGuestCount: number;
  /** What the booked terms kept when the guest cancelled (VAY-2100), as recorded. */
  cancellationOutcome?: BookedCancellationOutcome | null;
  /** The stay's latest automatic card refund (VAY-2205): failed ones need the hotel. */
  cardRefund?: PmsCardRefund;
  /** When the booking row was made (Booking Detail only): booked after free cancellation's last
   * day, it was never free to cancel (VAY-2392). Right for PMS manual bookings, the only ones the
   * reservation's cancellation panel shows; a booking-page stay's row predates its acceptance. */
  bookedAt?: PmsUtcDateTime;
  /**
   * VAY-2560: the booking's cancellation, decline and date changes that an AI asked for and a
   * person said Yes to, oldest first (Booking Detail only): "Made by AI · <name> said yes".
   * `approvedBy` is null when that person's name isn't known. Present only when there are any.
   */
  madeByAi?: PmsMadeByAiChange[];
  mealDescription?: string | null;
  bookedOffer?: { roomTypeId: string; roomName: string };
  roomLines?: ReturnType<typeof projectBookingRoomSelection>["roomLines"];
  roomCount?: number;
  pricing?: {
    totalAmount: PmsMoney;
    balanceAmount: PmsMoney;
    amountStatus?: "recorded" | "unverified";
  };
  payment?: {
    method: string | null;
    expectedMethod?: PmsExpectedPaymentMethod;
    status: string;
    breakdown?: {
      grossAmount: PmsMoney;
      stripeFee: PmsMoney;
      vayadaCommission: PmsMoney;
      netPayout: PmsMoney;
    };
  };
  hostResponseDeadlineAt?: PmsUtcDateTime | null;
  /** Pricing-v2 bank transfer or PayPal waiting for the payment, which the hotel confirms with
   * mark-paid; there is no separate accept step (VAY-2139). Present only when true. */
  awaitingHotelPaymentConfirmation?: true;
  /** VAY-2532 D1: the guest's card amount held while the booking waits (a request the hotel
   * hasn't answered): what accepting it captures. Present only while a card is authorized. */
  cardHold?: PmsMoney;
  /** VAY-2545: booked from a Concierge offer: the chat's channel and the offer's perk, which the
   * hotel gives free (decision 272, 4A). Present only for such bookings. */
  conciergeOffer?: { channel: "instagram"; perk: string | null };
};

export type PmsMadeByAiChange = {
  change:
    | "cancelled"
    | "declined"
    | "dates_changed"
    | "change_request_approved"
    | "change_request_declined"
    | "extras_accepted"
    | "extras_declined"
    | "marked_paid";
  approvedBy: string | null;
  at: PmsUtcDateTime;
};

export type PmsReservationListFilters = {
  status?: string;
  arrivalFrom?: PmsDate;
  arrivalTo?: PmsDate;
  search?: string;
  canReadGuestContact: boolean;
  /**
   * Whether `search` also matches guest emails and phone numbers; defaults to
   * `canReadGuestContact`. Never for an AI (VAY-2509): a search must not tell an AI app whether a
   * given contact is staying at the hotel.
   */
  searchGuestContact?: boolean;
  /**
   * `search` matches a whole reference, first name, last name or full name (any case) instead of
   * any part of one. For an AI (VAY-2509): a part search would let an AI app spell out a guest's
   * name or an OTA's reservation code letter by letter from which bookings match.
   */
  exactSearch?: boolean;
  limit: number;
  offset: number;
};

export type PmsOperationsReadResult<T> = {
  items: T[];
  sourceFreshness?: PmsSourceFreshness;
};

export type PmsOperationsPaginatedReadResult<T> = PmsOperationsReadResult<T> & {
  total: number;
};

export type PmsOperationsReadRepository = {
  listRoomsByPropertyId(propertyId: string): Promise<PmsOperationsReadResult<PmsRoom>>;
  listRoomTypesByPropertyId(propertyId: string): Promise<PmsOperationsReadResult<PmsRoomType>>;
  listLinkedInventoryGroupsByPropertyId?(
    propertyId: string,
  ): Promise<PmsOperationsReadResult<PmsLinkedInventoryGroup>>;
  findRoomTypeById(propertyId: string, roomTypeId: string): Promise<PmsRoomType | null>;
  listCalendarDaysByPropertyId(
    propertyId: string,
    range: { from: PmsDate; to: PmsDate },
  ): Promise<PmsOperationsReadResult<PmsCalendarDay>>;
  listRoomBlocksByPropertyId(
    propertyId: string,
    range?: { from?: PmsDate; to?: PmsDate },
  ): Promise<PmsOperationsReadResult<PmsRoomBlockSummary>>;
  listReservationsByPropertyId(
    propertyId: string,
    filters: PmsReservationListFilters,
  ): Promise<PmsOperationsPaginatedReadResult<PmsOperationalReservation>>;
  listReservationsOverlappingStayRangeByPropertyId?(
    propertyId: string,
    range: { from: PmsDate; to: PmsDate; canReadGuestContact: boolean },
  ): Promise<PmsOperationsPaginatedReadResult<PmsOperationalReservation>>;
  findReservationByGuestBookingId(
    propertyId: string,
    guestBookingId: string,
    canReadGuestContact?: boolean,
  ): Promise<PmsOperationalReservation | null>;
  close?(): Promise<void>;
};

export type PmsManualBookingAvailabilityReadPort = {
  getPhysicalRoomAvailability(
    propertyId: string,
    stays: readonly { roomId: string; checkIn: PmsDate; checkOut: PmsDate }[],
  ): Promise<readonly (boolean | null)[]>;
};

export type PmsOperationsReadPool = {
  query<T extends pg.QueryResultRow = pg.QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ): Promise<Pick<pg.QueryResult<T>, "rows" | "rowCount">>;
  end?(): Promise<void>;
};

export function createTargetPmsOperationsReadRepository(config: {
  connectionString: string;
  max?: number;
  pool?: PmsOperationsReadPool;
}): PmsOperationsReadRepository & PmsManualBookingAvailabilityReadPort {
  if (!config.connectionString.trim()) {
    throw new Error("PMS operations repository connectionString must not be empty");
  }

  const pool =
    config.pool ??
    new pg.Pool({
      connectionString: config.connectionString,
      max: config.max,
    });

  return {
    async listRoomsByPropertyId(propertyId) {
      const result = await pool.query<TargetPmsRoomRow>(
        `SELECT
           room.id::text AS "roomId",
           room.room_type_id::text AS "roomTypeId",
           room.room_number AS "roomNumber",
           room.floor,
           room.status,
           room.sort_order AS "sortOrder",
           room.room_metadata || jsonb_build_object('roomUnitsRevision', room_type.room_units_revision) AS "metadata"
         FROM pms.rooms room
         JOIN pms.room_types room_type
           ON room_type.id = room.room_type_id
          AND room_type.property_id = room.property_id
         WHERE room.property_id = $1
           AND room.operational_label_status = 'verified'
           AND room.room_number IS NOT NULL
         ORDER BY room.sort_order ASC, room.room_number ASC, room.id ASC`,
        [propertyId],
      );

      return {
        items: result.rows.map(toPmsRoom),
        sourceFreshness: {},
      };
    },

    async listRoomTypesByPropertyId(propertyId) {
      return listRoomTypes(pool, propertyId);
    },

    async listLinkedInventoryGroupsByPropertyId(propertyId) {
      const result = await pool.query<TargetPmsLinkedInventoryGroupRow>(
        `SELECT group_row.id::text AS "groupId", group_row.name, group_row.revision,
                COALESCE(array_agg(room_type.id::text ORDER BY room_type.sort_order, room_type.id)
                  FILTER (WHERE room_type.id IS NOT NULL), ARRAY[]::text[]) AS "memberRoomTypeIds"
         FROM pms.linked_inventory_groups group_row
         LEFT JOIN pms.room_types room_type
           ON room_type.property_id=group_row.property_id
          AND room_type.linked_inventory_group_id=group_row.id
         WHERE group_row.property_id=$1::uuid
         GROUP BY group_row.id, group_row.name, group_row.revision
         ORDER BY lower(group_row.name), group_row.id`,
        [propertyId],
      );
      return { items: result.rows.map(toPmsLinkedInventoryGroup), sourceFreshness: {} };
    },

    async getPhysicalRoomAvailability(propertyId, stays) {
      const result = await pool.query<{ available: boolean | null }>(
        `WITH requested AS (
           SELECT position::integer,
                  (value->>'roomId')::uuid AS room_id,
                  (value->>'checkIn')::date AS check_in,
                  (value->>'checkOut')::date AS check_out
           FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS input(value, position)
         )
         SELECT CASE WHEN room.id IS NULL THEN NULL ELSE
         room.status = 'available'
         AND room.operational_label_status = 'verified'
         AND room.room_number IS NOT NULL
         AND requested.check_in < requested.check_out
         AND NOT EXISTS (
           SELECT 1 FROM requested sibling
           WHERE sibling.position <> requested.position
             AND sibling.room_id = requested.room_id
             AND sibling.check_in < requested.check_out
             AND sibling.check_out > requested.check_in
         )
         AND NOT EXISTS (
           SELECT 1 FROM pms.room_blocks block
           WHERE block.property_id = room.property_id AND block.room_id = room.id
             AND block.status = 'active'
             AND block.starts_on < requested.check_out AND block.ends_on >= requested.check_in
         ) AND NOT EXISTS (
           SELECT 1 FROM pms.operational_booking_assignments assignment
           JOIN booking.guest_bookings booking
             ON booking.id = assignment.guest_booking_id
            AND booking.property_id = assignment.property_id
           WHERE assignment.property_id = room.property_id AND assignment.room_id = room.id
             AND assignment.assignment_status NOT IN ('canceled', 'released')
             AND COALESCE(assignment.check_in, booking.check_in) < requested.check_out
             AND COALESCE(assignment.check_out, booking.check_out) > requested.check_in
         ) AND NOT EXISTS (
           SELECT 1
           FROM generate_series(
             requested.check_in, requested.check_out - 1, interval '1 day'
           ) AS dates(stay_date)
           WHERE NOT EXISTS (
             SELECT 1
             FROM pms.inventory_days inventory
             WHERE inventory.property_id = room.property_id
               AND inventory.room_type_id = room.room_type_id
               AND inventory.stay_date = dates.stay_date
               AND inventory.status <> 'closed'
               AND inventory.effective_sellable_limit_count IS NOT NULL
               AND inventory.available_count >= (
                 SELECT COUNT(*)
                 FROM requested sibling
                 JOIN pms.rooms sibling_room
                   ON sibling_room.property_id = room.property_id
                  AND sibling_room.id = sibling.room_id
                  AND sibling_room.room_type_id = room.room_type_id
                 WHERE sibling.check_in <= dates.stay_date AND sibling.check_out > dates.stay_date
               )
           )
         ) END AS available
         FROM requested
         LEFT JOIN pms.rooms room
           ON room.property_id = $1::uuid AND room.id = requested.room_id
         ORDER BY requested.position`,
        [propertyId, JSON.stringify(stays)],
      );
      return result.rows.map((row) => row.available);
    },

    async findRoomTypeById(propertyId, roomTypeId) {
      const result = await listRoomTypes(pool, propertyId, roomTypeId);
      return result.items[0] ?? null;
    },

    async listCalendarDaysByPropertyId(propertyId, range) {
      const result = await pool.query<TargetPmsCalendarDayRow>(
        `SELECT
           inventory.stay_date::text AS "stayDate",
           inventory.room_type_id::text AS "roomTypeId",
           inventory.total_count AS "totalCount",
           inventory.assigned_count AS "assignedCount",
           (inventory.assigned_count - COALESCE(ineligible_holds.count, 0))::int
             AS "occupiedCount",
           inventory.blocked_count AS "blockedCount",
           inventory.available_count AS "availableCount",
           inventory.status,
           inventory.source_freshness AS "sourceFreshness",
           COALESCE(blocks.items, '[]'::jsonb) AS "blocks",
           COALESCE(assignments.refs, '[]'::jsonb) AS "assignmentRefs"
         FROM pms.inventory_days inventory
         JOIN pms.room_types room_type
           ON room_type.id = inventory.room_type_id
          AND room_type.property_id = inventory.property_id
         LEFT JOIN LATERAL (
           SELECT jsonb_agg(
                    jsonb_build_object(
                      'blockId', block.id::text,
                      'version', concat('room-block-v', block.revision),
                      'roomTypeId', block.room_type_id::text,
                      'roomId', block.room_id::text,
                      'startsOn', block.starts_on::text,
                      'endsOn', block.ends_on::text,
                      'blockedCount', block.blocked_count,
                      'reason', block.reason,
                      'status', block.status,
                      'kind', block.block_kind,
                      'sourceRoomTypeId', block.source_room_type_id::text,
                      'sourceRoomTypeName', source_type.name,
                      'sourceSummary', CASE
                        WHEN block.block_kind = 'linked_booking' THEN concat_ws(
                          ' · ',
                          CASE WHEN COALESCE(source_booking.public_reference,
                              receipt_booking.public_reference) IS NOT NULL
                            THEN concat('Booking ', COALESCE(source_booking.public_reference,
                              receipt_booking.public_reference))
                            ELSE 'Booking' END,
                          source_type.name
                        )
                        WHEN block.block_kind = 'linked_manual_block' THEN concat_ws(
                          ' · ',
                          concat('Block: ', source_block.reason),
                          source_type.name
                        )
                        ELSE NULL
                      END,
                      'protected', block.block_kind <> 'manual'
                    )
                    ORDER BY block.starts_on ASC, block.id ASC
                  ) AS items
           FROM pms.room_blocks block
           LEFT JOIN pms.room_types source_type
             ON source_type.id = block.source_room_type_id
            AND source_type.property_id = block.property_id
           LEFT JOIN pms.operational_booking_assignments source_assignment
             ON source_assignment.id = block.source_assignment_id
            AND source_assignment.property_id = block.property_id
           LEFT JOIN booking.guest_bookings source_booking
             ON source_booking.id = source_assignment.guest_booking_id
            AND source_booking.property_id = source_assignment.property_id
           LEFT JOIN LATERAL (
             SELECT booking.public_reference
             FROM booking.guest_bookings booking
             WHERE booking.property_id = block.property_id
               AND booking.booking_metadata #>> '{inventoryReservation,receiptId}' =
                 block.source_inventory_reservation_receipt_id::text
             ORDER BY booking.created_at, booking.id LIMIT 1
           ) receipt_booking ON TRUE
           LEFT JOIN pms.room_blocks source_block
             ON source_block.id = block.source_room_block_id
            AND source_block.property_id = block.property_id
           WHERE block.property_id = inventory.property_id
             AND block.room_type_id = inventory.room_type_id
             AND block.status = 'active'
             AND block.starts_on <= inventory.stay_date
             AND block.ends_on >= inventory.stay_date
         ) blocks ON TRUE
         LEFT JOIN LATERAL (
           SELECT SUM(hold.units)::int AS count
           FROM (
             SELECT GREATEST(0, receipt.room_count - COALESCE((
               SELECT COUNT(DISTINCT adopted.id)::int
               FROM booking.guest_bookings booking
               JOIN pms.operational_booking_assignments adopted
                 ON adopted.guest_booking_id = booking.id
                AND adopted.property_id = booking.property_id
                AND adopted.source = 'direct_booking'
               WHERE booking.property_id = receipt.property_id
                 AND (
                   (
                     adopted.room_type_id = receipt.room_type_id
                     AND (
                       booking.booking_metadata #>> '{inventoryReservation,receiptId}' =
                         receipt.receipt_id::text
                       OR booking.quote_session_id::text = receipt.quote_session_id
                       OR booking.booking_metadata #>> '{inventoryReservation,quoteSessionId}' =
                         receipt.quote_session_id
                     )
                   )
                   -- A booking engine booking's rooms, matched as pmsOccupiedInventory.ts does.
                   OR (
                     booking.booking_metadata #> '{inventoryReservation,receipts}' @>
                       jsonb_build_array(jsonb_build_object('receiptId', receipt.receipt_id::text))
                     AND adopted.assignment_payload #>> '{inventoryReservation,receiptId}' =
                       receipt.receipt_id::text
                     AND (
                       reservation_status.lifecycle_state = 'handed_off'
                       OR adopted.room_type_id = receipt.room_type_id
                     )
                     AND COALESCE(adopted.check_in, booking.check_in) = receipt.check_in
                     AND COALESCE(adopted.check_out, booking.check_out) = receipt.check_out
                   )
                 )
             ), 0)) AS units
             FROM pms.active_inventory_reservation_receipts receipt
             JOIN pms.inventory_reservation_statuses reservation_status
               ON reservation_status.receipt_id = receipt.receipt_id
              AND reservation_status.organization_id = receipt.organization_id
              AND reservation_status.property_id = receipt.property_id
             WHERE receipt.property_id = inventory.property_id
               AND receipt.room_type_id = inventory.room_type_id
               AND receipt.check_in <= inventory.stay_date
               AND receipt.check_out > inventory.stay_date
               AND reservation_status.lifecycle_state IN ('reserved', 'handed_off')
               AND NOT EXISTS (
                 SELECT 1
                 FROM booking.guest_bookings booking
                 WHERE booking.property_id = receipt.property_id
                   AND booking.lifecycle_status IN ('confirmed', 'completed')
                   AND (
                     booking.booking_metadata #>> '{inventoryReservation,receiptId}' =
                       receipt.receipt_id::text
                     OR booking.quote_session_id::text = receipt.quote_session_id
                     OR booking.booking_metadata #>> '{inventoryReservation,quoteSessionId}' =
                       receipt.quote_session_id
                     OR booking.booking_metadata #> '{inventoryReservation,receipts}' @>
                       jsonb_build_array(jsonb_build_object('receiptId', receipt.receipt_id::text))
                   )
               )
               -- A booking engine booking lists its holds in inventoryReservation.receipts. Once
               -- handed off, a hold stays so when the booking is cancelled; only its rooms are freed.
               AND NOT (
                 reservation_status.lifecycle_state = 'handed_off'
                 AND EXISTS (
                   SELECT 1
                   FROM booking.guest_bookings booking
                   WHERE booking.property_id = receipt.property_id
                     AND booking.lifecycle_status IN ('canceled', 'declined', 'expired')
                     AND booking.booking_metadata #> '{inventoryReservation,receipts}' @>
                       jsonb_build_array(jsonb_build_object('receiptId', receipt.receipt_id::text))
                 )
               )
             UNION ALL
             SELECT GREATEST(0, booking.room_count - COALESCE((
               SELECT COUNT(DISTINCT adopted.id)::int
               FROM pms.operational_booking_assignments adopted
               WHERE adopted.property_id = booking.property_id
                 AND adopted.guest_booking_id = booking.id
                 AND adopted.source = 'direct_booking'
                 AND adopted.room_type_id = inventory.room_type_id
                 AND COALESCE(adopted.check_in, booking.check_in) = booking.check_in
                 AND COALESCE(adopted.check_out, booking.check_out) = booking.check_out
             ), 0)) AS units
             FROM booking.guest_bookings booking
             WHERE booking.property_id = inventory.property_id
               AND booking.source_system = 'booking'
               AND booking.lifecycle_status IN ('draft', 'pending_payment')
               AND booking.booking_metadata #>> '{inventoryReservation,contractVersion}' =
                 'pms.inventory-reservation.v1'
               AND booking.booking_metadata #>> '{inventoryReservation,owner}' = 'pms'
               AND booking.booking_metadata #>> '{inventoryReservation,source}' = 'booking_engine'
               AND booking.booking_metadata #>> '{inventoryReservation,propertyId}' =
                 inventory.property_id::text
               AND booking.booking_metadata #>> '{inventoryReservation,roomTypeId}' =
                 inventory.room_type_id::text
               AND booking.check_in <= inventory.stay_date
               AND booking.check_out > inventory.stay_date
               AND NOT EXISTS (
                 SELECT 1
                 FROM pms.inventory_reservation_receipts receipt
                 WHERE receipt.property_id = booking.property_id
                   AND receipt.quote_session_id =
                     booking.booking_metadata #>> '{inventoryReservation,quoteSessionId}'
               )
           ) hold
         ) ineligible_holds ON TRUE
         LEFT JOIN LATERAL (
           SELECT jsonb_agg(assignment.id::text ORDER BY assignment.position, assignment.id) AS refs
           FROM pms.operational_booking_assignments assignment
           JOIN booking.guest_bookings booking
             ON booking.id = assignment.guest_booking_id
            AND booking.property_id = assignment.property_id
           WHERE assignment.property_id = inventory.property_id
             AND assignment.room_type_id = inventory.room_type_id
             AND assignment.assignment_status NOT IN ('canceled', 'released')
             AND booking.lifecycle_status IN ('confirmed', 'completed')
             AND COALESCE(assignment.check_in, booking.check_in) <= inventory.stay_date
             AND COALESCE(assignment.check_out, booking.check_out) > inventory.stay_date
             AND (
               assignment.source <> 'direct_booking'
               OR EXISTS (
                 SELECT 1
                 FROM pms.inventory_reservation_receipts receipt
                 WHERE receipt.property_id = booking.property_id
                   AND (
                     booking.booking_metadata #>> '{inventoryReservation,receiptId}' =
                       receipt.receipt_id::text
                     OR booking.quote_session_id::text = receipt.quote_session_id
                     OR booking.booking_metadata #>> '{inventoryReservation,quoteSessionId}' =
                       receipt.quote_session_id
                   )
               )
               OR (
                 COALESCE(assignment.check_in, booking.check_in) = booking.check_in
                 AND COALESCE(assignment.check_out, booking.check_out) = booking.check_out
                 AND (
                   booking.booking_metadata #>> '{inventoryReservation,contractVersion}'
                     IS DISTINCT FROM 'pms.inventory-reservation.v1'
                   OR booking.booking_metadata #>> '{inventoryReservation,roomTypeId}' =
                     assignment.room_type_id::text
                 )
               )
             )
         ) assignments ON TRUE
         WHERE inventory.property_id = $1
           AND inventory.stay_date >= $2::date
           AND inventory.stay_date <= $3::date
         ORDER BY inventory.stay_date ASC, room_type.sort_order ASC`,
        [propertyId, range.from, range.to],
      );

      return {
        items: result.rows.map(toPmsCalendarDay),
        sourceFreshness: {},
      };
    },

    async listRoomBlocksByPropertyId(propertyId, range) {
      const { whereSql, params } = toRoomBlockWhere(propertyId, range);
      const result = await pool.query<TargetPmsRoomBlockRow>(
        `SELECT
           block.id::text AS "blockId",
           block.revision,
           block.room_type_id::text AS "roomTypeId",
           block.room_id::text AS "roomId",
           block.starts_on AS "startsOn",
           block.ends_on AS "endsOn",
           block.blocked_count AS "blockedCount",
           block.reason,
           block.status,
           block.block_kind AS kind,
           block.source_room_type_id::text AS "sourceRoomTypeId",
           source_type.name AS "sourceRoomTypeName",
           CASE
             WHEN block.block_kind = 'linked_booking' THEN concat_ws(
               ' · ',
               CASE WHEN COALESCE(source_booking.public_reference,
                   receipt_booking.public_reference) IS NOT NULL
                 THEN concat('Booking ', COALESCE(source_booking.public_reference,
                   receipt_booking.public_reference))
                 ELSE 'Booking' END,
               source_type.name
             )
             WHEN block.block_kind = 'linked_manual_block' THEN concat_ws(
               ' · ', concat('Block: ', source_block.reason), source_type.name
             )
             ELSE NULL
           END AS "sourceSummary"
         FROM pms.room_blocks block
         JOIN pms.room_types room_type
           ON room_type.id = block.room_type_id
          AND room_type.property_id = block.property_id
         LEFT JOIN pms.room_types source_type
           ON source_type.id = block.source_room_type_id
          AND source_type.property_id = block.property_id
         LEFT JOIN pms.operational_booking_assignments source_assignment
           ON source_assignment.id = block.source_assignment_id
          AND source_assignment.property_id = block.property_id
         LEFT JOIN booking.guest_bookings source_booking
           ON source_booking.id = source_assignment.guest_booking_id
          AND source_booking.property_id = source_assignment.property_id
         LEFT JOIN LATERAL (
           SELECT booking.public_reference
           FROM booking.guest_bookings booking
           WHERE booking.property_id = block.property_id
             AND booking.booking_metadata #>> '{inventoryReservation,receiptId}' =
               block.source_inventory_reservation_receipt_id::text
           ORDER BY booking.created_at, booking.id LIMIT 1
         ) receipt_booking ON TRUE
         LEFT JOIN pms.room_blocks source_block
           ON source_block.id = block.source_room_block_id
          AND source_block.property_id = block.property_id
         WHERE ${whereSql}
         ORDER BY block.starts_on ASC, room_type.sort_order ASC, block.id ASC`,
        params,
      );

      return {
        items: result.rows.map(toPmsRoomBlockSummary),
        sourceFreshness: {},
      };
    },

    async listReservationsByPropertyId(propertyId, filters) {
      const { canReadGuestContact } = filters;
      const propertyPlan = await readPropertyPlan(pool, propertyId);
      const { whereSql, params } = toReservationWhere(propertyId, filters, propertyPlan);
      const listParams = [...params, filters.limit, filters.offset];
      const limitParam = params.length + 1;
      const offsetParam = params.length + 2;

      const [reservationResult, countResult] = await Promise.all([
        pool.query<TargetPmsOperationalReservationRow>(
          `${pmsOperationalReservationSelectSql(canReadGuestContact)}
           WHERE ${whereSql}
           ORDER BY booking.check_in ASC, booking.public_reference ASC
           LIMIT $${limitParam} OFFSET $${offsetParam}`,
          listParams,
        ),
        pool.query<{ total: string }>(
          `SELECT COUNT(*)::text AS total
	           FROM booking.guest_bookings booking
	           LEFT JOIN LATERAL (
	             SELECT assignment.assignment_status, assignment.assignment_payload
	             FROM pms.operational_booking_assignments assignment
	             WHERE assignment.guest_booking_id = booking.id
	               AND assignment.property_id = booking.property_id
             ORDER BY assignment.position, assignment.created_at, assignment.id
             LIMIT 1
           ) primary_assignment ON TRUE
           LEFT JOIN LATERAL (
             SELECT guest.first_name, guest.last_name${pmsGuestContactSelectSql(canReadGuestContact)}
             FROM booking.booking_guests guest
             WHERE guest.guest_booking_id = booking.id
             ORDER BY
               CASE guest.guest_role
                 WHEN 'booker' THEN 0
                 WHEN 'primary_guest' THEN 1
                 ELSE 2
               END,
               guest.created_at,
               guest.id
             LIMIT 1
           ) primary_guest ON TRUE
           WHERE ${whereSql}`,
          params,
        ),
      ]);

      return {
        items: reservationResult.rows.map((row) =>
          toPmsOperationalReservation(row, propertyPlan, canReadGuestContact),
        ),
        total: toInteger(countResult.rows[0]?.total ?? 0),
        sourceFreshness: {},
      };
    },

    async listReservationsOverlappingStayRangeByPropertyId(propertyId, range) {
      const { canReadGuestContact } = range;
      const result = await pool.query<TargetPmsOperationalReservationRow>(
        `${pmsOperationalReservationSelectSql(canReadGuestContact)}
         WHERE booking.property_id = $1
           AND booking.check_in < $2::date
           AND booking.check_out > $3::date
         ORDER BY booking.check_in ASC, booking.public_reference ASC`,
        [propertyId, range.to, range.from],
      );

      const propertyPlan = result.rows.length ? await readPropertyPlan(pool, propertyId) : null;
      return {
        items: propertyPlan
          ? result.rows.map((row) =>
              toPmsOperationalReservation(row, propertyPlan, canReadGuestContact),
            )
          : [],
        total: result.rows.length,
        sourceFreshness: {},
      };
    },

    async findReservationByGuestBookingId(propertyId, guestBookingId, canReadGuestContact = false) {
      const result = await pool.query<TargetPmsOperationalReservationRow>(
        `${pmsOperationalReservationSelectSql(canReadGuestContact, { bookedCancellation: true })}
         WHERE booking.property_id = $1
           AND booking.id = $2`,
        [propertyId, guestBookingId],
      );

      if (!result.rows[0]) return null;
      const propertyPlan = await readPropertyPlan(pool, propertyId);
      return toPmsOperationalReservation(result.rows[0], propertyPlan, canReadGuestContact);
    },

    async close() {
      await pool.end?.();
    },
  };
}

type TargetPmsRoomRow = {
  roomId: string;
  roomTypeId: string;
  roomNumber: string;
  floor: string | null;
  status: PmsRoomStatus;
  sortOrder: number;
  metadata: unknown;
};

type TargetPmsRoomTypeRow = {
  roomTypeId: string;
  roomFactsRevision: string | number;
  name: string;
  description: string;
  category: string | null;
  occupancyLimits: unknown;
  attributes: unknown;
  amenities: unknown;
  media: unknown;
  roomMediaRevision: string | number;
  roomAmenitiesRevision: string | number;
  baseRateAmount: string | number;
  currency: string;
  active: boolean;
  sortOrder: number;
  ratePlans: unknown;
  minStayNights: number | null;
  maxStayNights: number | null;
  closedToArrival: boolean;
  closedToDeparture: boolean;
  activeRuleCount: string | number;
  roomCount: string | number;
};

type TargetPmsRoomBlockRow = {
  blockId: string;
  revision: number;
  roomTypeId: string;
  roomId: string | null;
  startsOn: Date | string;
  endsOn: Date | string;
  blockedCount: number;
  reason: string;
  status: PmsRoomBlockStatus;
  kind: PmsRoomBlockKind;
  sourceRoomTypeId: string | null;
  sourceRoomTypeName: string | null;
  sourceSummary: string | null;
};

type TargetPmsLinkedInventoryGroupRow = {
  groupId: string;
  name: string;
  revision: number | string;
  memberRoomTypeIds: string[];
};

type TargetPmsCalendarDayRow = {
  stayDate: Date | string;
  roomTypeId: string;
  totalCount: number;
  assignedCount: number;
  occupiedCount: number;
  blockedCount: number;
  availableCount: number;
  status: PmsCalendarStatus;
  blocks: unknown;
  assignmentRefs: unknown;
  sourceFreshness: unknown;
};

type TargetPmsOperationalReservationRow = {
  guestBookingId: string;
  bookingReference: string;
  status: string;
  source: PmsReservationSource;
  checkIn: Date | string;
  checkOut: Date | string;
  adults: number;
  children: number;
  primaryGuestDisplayName: string | null;
  primaryGuestEmail: string | null;
  primaryGuestPhone: string | null;
  primaryGuestCountryCode: string | null;
  primaryGuestSpecialRequests: string | null;
  guestContactAccepted: boolean;
  addOns: unknown;
  assignments: unknown;
  checkinCompletedAt: Date | string | null;
  checkinPendingFlags: unknown;
  checkoutCompletedAt: Date | string | null;
  checkoutPendingFlags: unknown;
  privateNoteCount: string | number;
  additionalGuestCount: string | number;
  cancellationOutcome?: unknown;
  cardRefund?: unknown;
  bookedAt?: Date | string | null;
  madeByAi?: unknown;
  bookedRoomTypeId: string;
  selectedRoomOffer?: unknown;
  bookedRoomName: string;
  roomCount: string | number;
  amountStatus?: "recorded" | "unverified";
  totalAmount: string | number;
  balanceAmount: string | number;
  currency: string;
  paymentMethod: string | null;
  expectedPaymentMethod: PmsExpectedPaymentMethod;
  paymentStatus: string;
  paymentBreakdown: unknown;
  hostResponseDeadlineAt: string | null;
  awaitingHotelPaymentConfirmation?: boolean;
  /** The booking's card payment as accepting it would capture it (VAY-2532 D1). */
  cardPayment?: unknown;
  conciergeOffer?: unknown;
};

const PMS_OPERATIONAL_RESERVATION_STATUS_SQL = `CASE
  WHEN primary_assignment.assignment_payload ->> 'operationalStatus' = 'no_show'
    THEN 'no_show'
  WHEN primary_assignment.assignment_status IN ('checked_in', 'in_house', 'checked_out')
    THEN primary_assignment.assignment_status
  ELSE booking.lifecycle_status
END`;

const PMS_OPERATIONAL_RESERVATION_SOURCE_SQL = `COALESCE(
  primary_assignment.source,
  CASE
    WHEN booking.source_system = 'migration' THEN 'migration'
    WHEN booking.source_system = 'pms' THEN 'migration'
    ELSE 'direct_booking'
  END
)`;

// The terms a stay was booked under, all immutable, so republishing never rewrites them: a manual
// stay's stored offer in the stored publication revision (VAY-2089), or a booking-engine stay's
// offer in its stored quote acceptance (VAY-2100).
const BOOKED_OFFER_CANCELLATION_JOIN_SQL = `LEFT JOIN LATERAL (
    SELECT terms.terms->'cancellation' AS cancellation
    FROM pms.pricing_v2_rooms price_room
    CROSS JOIN LATERAL jsonb_array_elements(price_room.configuration->'offers') AS offer(value)
    JOIN booking.pricing_v2_offer_terms terms
      ON terms.property_id = price_room.property_id AND terms.room_type_id = price_room.room_type_id
     AND terms.offer_id = offer.value->>'id' AND terms.revision::text = offer.value->>'termsRevision'
    WHERE price_room.property_id = assignment.property_id
      AND price_room.room_type_id = assignment.room_type_id
      AND price_room.revision = CASE
        WHEN assignment.assignment_payload->'pricingOffer'->>'pricingRevision' ~ '^[0-9]{1,9}$'
        THEN (assignment.assignment_payload->'pricingOffer'->>'pricingRevision')::integer END
      AND offer.value->>'id' = assignment.assignment_payload->'pricingOffer'->>'offerId'
    LIMIT 1
  ) booked_offer ON TRUE
  LEFT JOIN LATERAL (
    SELECT term.value->'cancellation' AS cancellation
    FROM booking.pricing_quote_acceptances acceptance
    CROSS JOIN LATERAL jsonb_array_elements(acceptance.quote_snapshot->'stay'->'rooms') AS room(value)
    CROSS JOIN LATERAL jsonb_array_elements(acceptance.quote_snapshot->'evidence'->'terms') AS term(value)
    WHERE acceptance.property_id = assignment.property_id
      AND acceptance.guest_booking_id = assignment.guest_booking_id
      AND acceptance.id::text = assignment.assignment_payload->'pricingAcceptance'->>'acceptanceId'
      -- Through the booked room selection, so moving the stay to another room type keeps its terms.
      AND room.value->>'selectionId' = assignment.assignment_payload->'pricingAcceptance'->>'selectionId'
      AND term.value->>'roomTypeId' = room.value->>'roomTypeId'
      AND term.value->>'offerId' = room.value->>'offerId'
    LIMIT 1
  ) accepted_offer ON TRUE`;

// VAY-2205: the stay's latest automatic card refund, for the reservation page.
/** The stay's latest card refund (VAY-2205): its status, amount and Stripe's reason, with who
 * cancelled and when from the first attempt (a retry is the hotel asking again, not a new cancel),
 * and what the card payment was. Reads `booking` from the enclosing query. */
export const CARD_REFUND_SQL = `(
  SELECT jsonb_build_object(
    'status', command.status, 'amount', command.amount::text, 'currency', trim(command.currency),
    'requestedBy', first_attempt.requested_by, 'failureReason', command.failure_reason,
    'createdAt', first_attempt.created_at, 'settledAt', command.settled_at,
    'paidAmount', payment.amount::text)
  FROM finance.card_refund_commands command
  JOIN LATERAL (
    SELECT earliest.requested_by, earliest.created_at
    FROM finance.card_refund_commands earliest
    WHERE earliest.payment_id = command.payment_id AND earliest.property_id = command.property_id
    ORDER BY earliest.created_at, earliest.id
    LIMIT 1
  ) first_attempt ON TRUE
  LEFT JOIN finance.payments payment
    ON payment.id = command.payment_id AND payment.property_id = command.property_id
  WHERE command.property_id = booking.property_id AND command.guest_booking_id = booking.id
  ORDER BY command.created_at DESC, command.id DESC
  LIMIT 1
)`;

// VAY-2560: the status events an AI change a person said Yes to wrote (bookingHostActions.ts).
const MADE_BY_AI_SQL = `(
  SELECT jsonb_agg(jsonb_build_object(
           'eventType', event.event_type,
           'action', event.event_payload ->> 'action',
           'approvedBy', (SELECT users.name FROM identity.users users
                          WHERE users.id = CASE
                            WHEN event.event_payload #>> '{madeByAi,approvedByUserId}'
                                 ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                            THEN (event.event_payload #>> '{madeByAi,approvedByUserId}')::uuid
                          END),
           'at', event.occurred_at
         ) ORDER BY event.occurred_at, event.id)
  FROM booking.booking_status_events event
  WHERE event.guest_booking_id = booking.id
    AND event.event_payload ? 'madeByAi'
    AND event.event_type IN ('guest_booking.canceled', 'guest_booking.declined',
                             'guest_booking.host_dates_updated', '${AI_BOOKING_CHANGE_EVENT}')
)`;

const CANCELLATION_OUTCOME_SQL = `(
  SELECT event.event_payload->'cancellationOutcome'
  FROM booking.booking_status_events event
  WHERE event.guest_booking_id = booking.id
    AND event.event_type = 'guest_booking.canceled'
  ORDER BY event.occurred_at DESC, event.id DESC
  LIMIT 1
)`;

/** `bookedCancellation` reads each stay's booked offer terms and the recorded cancellation
 * outcome; only Booking Detail needs them, so list and calendar reads skip the joins. */
function pmsOperationalReservationSelectSql(
  canReadGuestContact: boolean,
  { bookedCancellation = false }: { bookedCancellation?: boolean } = {},
): string {
  return `SELECT
  booking.id::text AS "guestBookingId",
  booking.public_reference AS "bookingReference",
  ${PMS_OPERATIONAL_RESERVATION_STATUS_SQL} AS "status",
  ${PMS_OPERATIONAL_RESERVATION_SOURCE_SQL} AS "source",
  booking.check_in::text AS "checkIn",
  booking.check_out::text AS "checkOut",
  booking.adults,
  booking.children,
  NULLIF(
    trim(
      concat_ws(
        ' ',
        NULLIF(primary_guest.first_name, ''),
        NULLIF(primary_guest.last_name, '')
      )
    ),
    ''
  ) AS "primaryGuestDisplayName",
  ${canReadGuestContact ? "primary_guest.email" : "NULL::text"} AS "primaryGuestEmail",
  ${canReadGuestContact ? "primary_guest.phone" : "NULL::text"} AS "primaryGuestPhone",
  primary_guest.country_code AS "primaryGuestCountryCode",
  primary_guest.special_requests AS "primaryGuestSpecialRequests",
  ${BOOKING_HAS_EVER_BEEN_ACCEPTED_SQL} AS "guestContactAccepted",
  COALESCE(
    NULLIF(booking.booking_metadata #>> '{selectedOffer,roomTypeId}', ''),
    NULLIF(quote.selected_offer_snapshot ->> 'roomTypeId', ''),
    ''
  ) AS "bookedRoomTypeId",
  COALESCE(
    NULLIF(booking.booking_metadata #>> '{selectedOffer,roomName}', ''),
    NULLIF(quote.selected_offer_snapshot ->> 'roomName', ''),
    ''
  ) AS "bookedRoomName",
  COALESCE(booking.booking_metadata->'selectedOffer',quote.selected_offer_snapshot) AS "selectedRoomOffer",
  booking.room_count AS "roomCount",
  CASE WHEN booking.booking_metadata->>'airbnbMoneyStatus'='unverified'
    THEN 'unverified' ELSE 'recorded' END AS "amountStatus",
  booking.total_amount AS "totalAmount",
  booking.balance_amount AS "balanceAmount",
  booking.currency,
  booking.booking_metadata ->> 'paymentMethod' AS "paymentMethod",
  booking.expected_payment_method AS "expectedPaymentMethod",
  booking.payment_status AS "paymentStatus",
  card_payment.breakdown AS "paymentBreakdown",
  COALESCE(
    booking.booking_metadata ->> 'acceptedPaymentDeadlineAt',
    booking.booking_metadata ->> 'hostResponseDeadlineAt',
    booking.booking_metadata ->> 'pendingExpiresAt'
  ) AS "hostResponseDeadlineAt",
  (booking.lifecycle_status = 'pending_payment'
    AND booking.booking_metadata ->> 'targetSource' = 'pricing_quote_draft'
    AND booking.booking_metadata ->> 'paymentMethod' IN ('bank_transfer', 'paypal')
  ) AS "awaitingHotelPaymentConfirmation",
  -- VAY-2532 D1: the card payment accepting captures (the accept command's own choice of it).
  (SELECT jsonb_build_object('amountDecimal', card.amount::text, 'currency', card.currency,
            'status', card.status)
     FROM finance.payments card
    WHERE card.property_id = booking.property_id
      AND card.guest_booking_id = booking.id
      AND card.payment_method = 'card'
      AND (booking.active_card_payment_id IS NULL OR booking.active_card_payment_id = card.id)
      AND card.payment_metadata->>'supersededByEdit' IS DISTINCT FROM 'true'
      AND card.provider_payment_intent_id IS NOT NULL
    ORDER BY card.created_at DESC, card.id DESC
    LIMIT 1) AS "cardPayment",
  booking.booking_metadata -> 'conciergeOffer' AS "conciergeOffer",
  COALESCE(assignments.items, '[]'::jsonb) AS "assignments",
  COALESCE(addons.items, '[]'::jsonb) AS "addOns",
  checkin.completed_at AS "checkinCompletedAt",
  COALESCE(checkin.pending_flags, '[]'::jsonb) AS "checkinPendingFlags",
  checkout.completed_at AS "checkoutCompletedAt",
  COALESCE(checkout.pending_flags, '[]'::jsonb) AS "checkoutPendingFlags",
  COALESCE(private_notes.note_count, 0) AS "privateNoteCount",
  COALESCE(additional_guests.guest_count, 0) AS "additionalGuestCount",
  ${bookedCancellation ? CANCELLATION_OUTCOME_SQL : "NULL::jsonb"} AS "cancellationOutcome",
  ${bookedCancellation ? CARD_REFUND_SQL : "NULL::jsonb"} AS "cardRefund",
  ${bookedCancellation ? "booking.created_at" : "NULL::timestamptz"} AS "bookedAt",
  ${bookedCancellation ? MADE_BY_AI_SQL : "NULL::jsonb"} AS "madeByAi"
FROM booking.guest_bookings booking
LEFT JOIN booking.quote_sessions quote
  ON quote.id = booking.quote_session_id
 AND quote.property_id = booking.property_id
LEFT JOIN LATERAL (
  SELECT jsonb_build_object(
           'grossAmount', jsonb_build_object(
             'amountDecimal', payment.processor_fee_breakdown ->> 'grossAmount',
             'currency', payment.processor_fee_breakdown ->> 'currency'
           ),
           'stripeFee', jsonb_build_object(
             'amountDecimal', payment.processor_fee_breakdown ->> 'stripeFeeAmount',
             'currency', payment.processor_fee_breakdown ->> 'currency'
           ),
           'vayadaCommission', jsonb_build_object(
             'amountDecimal', payment.processor_fee_breakdown ->> 'applicationFeeAmount',
             'currency', payment.processor_fee_breakdown ->> 'currency'
           ),
           'netPayout', jsonb_build_object(
             'amountDecimal', payment.processor_fee_breakdown ->> 'netPayoutAmount',
             'currency', payment.processor_fee_breakdown ->> 'currency'
           )
         ) AS breakdown
  FROM finance.payments payment
  WHERE payment.property_id = booking.property_id
    AND payment.guest_booking_id = booking.id
    AND payment.payment_method = 'card'
    AND payment.payment_metadata ->> 'chargeType' = 'direct'
    AND payment.processor_fee_breakdown ->> 'status' = 'available'
  ORDER BY payment.created_at DESC, payment.id DESC
  LIMIT 1
) card_payment ON TRUE
LEFT JOIN LATERAL (
  SELECT assignment.*
  FROM pms.operational_booking_assignments assignment
  WHERE assignment.guest_booking_id = booking.id
    AND assignment.property_id = booking.property_id
  ORDER BY assignment.position, assignment.created_at, assignment.id
  LIMIT 1
) primary_assignment ON TRUE
LEFT JOIN LATERAL (
  SELECT guest.first_name, guest.last_name${pmsGuestContactSelectSql(canReadGuestContact)}, guest.country_code,
    guest.special_requests
  FROM booking.booking_guests guest
  WHERE guest.guest_booking_id = booking.id
  ORDER BY
    CASE guest.guest_role
      WHEN 'booker' THEN 0
      WHEN 'primary_guest' THEN 1
      ELSE 2
    END,
    guest.created_at,
    guest.id
  LIMIT 1
) primary_guest ON TRUE
LEFT JOIN LATERAL (
  SELECT jsonb_agg(
           jsonb_build_object(
             'assignmentId', assignment.id::text,
             'roomTypeId', assignment.room_type_id::text,
             'ratePlanId', assignment.rate_plan_id::text,
             -- Manual bookings keep the offer in pricingOffer, booking-engine ones in pricingAcceptance,
             -- Channex ones on an offer-owned rate plan in channexOffer (VAY-2108), which names the
             -- offer only while the stay keeps that offer's room type and Channex rate plan.
             'pricingOfferId', COALESCE(assignment.assignment_payload->'pricingOffer'->>'offerId',
               assignment.assignment_payload->'pricingAcceptance'->>'offerId',
               CASE WHEN assignment.assignment_payload->'channexOffer'->>'roomTypeId' = assignment.room_type_id::text
                 AND assignment.assignment_payload->'channexOffer'->>'externalRatePlanId'
                   = assignment.assignment_payload->'channexStay'->>'externalRatePlanId'
                 THEN assignment.assignment_payload->'channexOffer'->>'offerId' END),
             'childAgesAtCheckIn', COALESCE(assignment.assignment_payload->'childAgesAtCheckIn',
               assignment.assignment_payload->'pricingOffer'->'childAgesAtCheckIn',
               assignment.assignment_payload->'pricingAcceptance'->'childAgesAtCheckIn'),
             'bookedCancellation', ${bookedCancellation ? "COALESCE(booked_offer.cancellation, accepted_offer.cancellation)" : "NULL"},
             'roomId', assignment.room_id::text,
             'roomNumber', room.room_number,
             'position', assignment.position,
             'assignmentStatus', assignment.assignment_status,
             'channel', assignment.channel,
             'assignedAt', to_jsonb(assignment.assigned_at),
             'updatedAt', to_jsonb(assignment.updated_at),
             'stay', CASE WHEN assignment.stay_evidence_kind = 'exact' THEN
               jsonb_build_object(
                 'checkIn', assignment.check_in::text,
                 'checkOut', assignment.check_out::text,
                 'adults', assignment.adults,
                 'children', assignment.children
               )
             END,
             'nightly', COALESCE(nightly.items, '[]'::jsonb)
           )
           ORDER BY assignment.position, assignment.created_at, assignment.id
         ) AS items
  FROM pms.operational_booking_assignments assignment
  LEFT JOIN pms.rooms room
    ON room.id = assignment.room_id
   AND room.property_id = assignment.property_id
  ${bookedCancellation ? BOOKED_OFFER_CANCELLATION_JOIN_SQL : ""}
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(
             jsonb_build_object(
               'serviceDate', applied.stay_date::text,
               'applied', CASE WHEN applied.amount IS NULL THEN NULL ELSE
                 jsonb_build_object(
                   'amountDecimal', applied.amount::text,
                   'currency', applied.currency
                 )
               END,
               'evidenceQuality', applied.evidence_quality
             ) ORDER BY applied.stay_date
           ) AS items
    FROM (
      SELECT evidence.stay_date, evidence.currency,
        CASE WHEN COUNT(evidence.gross_room_amount) = 0 THEN NULL
          ELSE SUM(evidence.gross_room_amount) END AS amount,
        (array_agg(evidence.evidence_quality ORDER BY evidence.source_revision DESC,
          evidence.created_at DESC,evidence.id DESC))[1] AS evidence_quality
      FROM booking.nightly_revenue_evidence evidence
      WHERE evidence.property_id = assignment.property_id
        AND evidence.guest_booking_id = assignment.guest_booking_id
        AND evidence.line_position = assignment.position
        AND evidence.economic_event NOT IN ('refund','retained_charge')
        AND (assignment.stay_evidence_kind <> 'exact' OR
          (evidence.stay_date >= assignment.check_in AND evidence.stay_date < assignment.check_out))
      GROUP BY evidence.stay_date, evidence.currency
    ) applied
  ) nightly ON TRUE
  WHERE assignment.guest_booking_id = booking.id
    AND assignment.property_id = booking.property_id
) assignments ON TRUE
LEFT JOIN LATERAL (
  -- One booking writes its lines at once, so they share created_at: checkout's order (the
  -- catalogue's, by add-on id) comes next, not a random selection id (VAY-2409).
  SELECT jsonb_agg(
           jsonb_build_object(
             'selectionId', item.selection_id::text,
             'addonId', item.addon_key,
             'name', item.addon_name,
             -- A per-guest extra counts its guests, as checkout showed it (VAY-2434).
             'quantity', ${bookedAddonQuantitySql("item", "active_selection")},
             'serviceDates', item.service_dates
           ) ORDER BY item.created_at, active_selection.addon_definition_id, item.selection_id,
             item.item_ordinality
         ) AS items
  FROM booking.booking_addon_selection_items item
  JOIN booking.active_booking_addon_selections active_selection
    ON active_selection.id = item.selection_id
   AND active_selection.property_id = item.property_id
   AND active_selection.guest_booking_id = item.guest_booking_id
  WHERE item.guest_booking_id = booking.id
    AND item.property_id = booking.property_id
) addons ON TRUE
LEFT JOIN LATERAL (
  SELECT record.completed_at, record.pending_flags
  FROM pms.booking_checkin_records record
  WHERE record.guest_booking_id = booking.id
    AND record.property_id = booking.property_id
  ORDER BY record.completed_at DESC, record.id DESC
  LIMIT 1
) checkin ON TRUE
LEFT JOIN LATERAL (
  SELECT record.completed_at, record.pending_flags
  FROM pms.booking_checkout_records record
  WHERE record.guest_booking_id = booking.id
    AND record.property_id = booking.property_id
  ORDER BY record.completed_at DESC, record.id DESC
  LIMIT 1
) checkout ON TRUE
LEFT JOIN LATERAL (
  SELECT COUNT(*) AS note_count
  FROM pms.booking_notes_private note
  WHERE note.guest_booking_id = booking.id
    AND note.property_id = booking.property_id
) private_notes ON TRUE
LEFT JOIN LATERAL (
  SELECT COUNT(*) AS guest_count
  FROM booking.booking_guests guest
  WHERE guest.guest_booking_id = booking.id
    AND guest.guest_role = 'additional_guest'
) additional_guests ON TRUE`;
}

function pmsGuestContactSelectSql(canReadGuestContact: boolean): string {
  return canReadGuestContact ? ", guest.email, guest.phone" : "";
}

async function listRoomTypes(
  pool: PmsOperationsReadPool,
  propertyId: string,
  roomTypeId?: string,
): Promise<PmsOperationsReadResult<PmsRoomType>> {
  const params: unknown[] = [propertyId];
  const roomTypeFilter = roomTypeId ? "AND room_type.id = $2" : "";
  if (roomTypeId) params.push(roomTypeId);

  const result = await pool.query<TargetPmsRoomTypeRow>(
    `SELECT
       room_type.id::text AS "roomTypeId",
       room_type.room_facts_revision AS "roomFactsRevision",
       room_type.name,
       room_type.description,
       room_type.category,
       room_type.occupancy_limits AS "occupancyLimits",
       room_type.room_attributes AS "attributes",
       room_type.amenities_snapshot AS "amenities",
       CASE
         WHEN jsonb_typeof(room_type.media_snapshot) = 'array'
          AND EXISTS (
            SELECT 1
            FROM jsonb_array_elements(room_type.media_snapshot) legacy_media(item)
            WHERE jsonb_typeof(legacy_media.item) <> 'object'
               OR jsonb_typeof(legacy_media.item -> 'mediaObjectId') IS DISTINCT FROM 'string'
          )
           THEN room_type.media_snapshot
         ELSE COALESCE(room_media.items, room_type.media_snapshot)
       END AS "media",
       room_type.room_media_revision AS "roomMediaRevision",
       room_type.room_amenities_revision AS "roomAmenitiesRevision",
       room_type.base_rate_amount AS "baseRateAmount",
       room_type.currency,
       room_type.active,
       room_type.sort_order AS "sortOrder",
       COALESCE(rate_plans.items, '[]'::jsonb) AS "ratePlans",
       rate_rules.min_stay_nights AS "minStayNights",
       rate_rules.max_stay_nights AS "maxStayNights",
       COALESCE(rate_rules.closed_to_arrival, FALSE) AS "closedToArrival",
       COALESCE(rate_rules.closed_to_departure, FALSE) AS "closedToDeparture",
       COALESCE(rate_rules.active_rule_count, 0) AS "activeRuleCount",
       COALESCE(room_counts.room_count, 0) AS "roomCount"
     FROM pms.room_types room_type
     LEFT JOIN LATERAL (
       SELECT jsonb_agg(
                jsonb_build_object(
                  'mediaObjectId', assignment.platform_media_object_id::text,
                  'url', variant.public_cdn_url,
                  'altText', assignment.alt_text
                )
                ORDER BY assignment.sort_order, assignment.platform_media_object_id
              ) AS items
       FROM pms.room_type_media assignment
       JOIN platform.media_objects media_object
         ON media_object.id = assignment.platform_media_object_id
        AND media_object.property_id = assignment.property_id
        AND media_object.visibility = 'public'
        AND media_object.lifecycle_status = 'active'
        AND media_object.public_approved = TRUE
       JOIN LATERAL (
         SELECT media_variant.public_cdn_url
         FROM platform.media_variants media_variant
         WHERE media_variant.media_object_id = media_object.id
           AND media_variant.visibility = 'public'
           AND media_variant.public_cdn_url IS NOT NULL
         ORDER BY
           CASE media_variant.variant_name
             WHEN 'thumbnail' THEN 0
             WHEN 'large' THEN 1
             WHEN 'original_safe' THEN 2
             ELSE 3
           END,
           media_variant.id
         LIMIT 1
       ) variant ON TRUE
       WHERE assignment.property_id = room_type.property_id
         AND assignment.room_type_id = room_type.id
     ) room_media ON TRUE
     LEFT JOIN LATERAL (
       SELECT jsonb_agg(
                jsonb_build_object(
                  'ratePlanId', rate_plan.id::text,
                  'pricingContractVersion', rate_plan.pricing_contract_version,
                  'code', rate_plan.code,
                  'name', rate_plan.name,
                  'rateType', rate_plan.rate_type,
                  'mealPlan', rate_plan.meal_plan,
                  'baseRate', jsonb_build_object(
                    'amountDecimal', rate_plan.base_rate_amount::text,
                    'currency', rate_plan.currency
                  ),
                  'cancellationPolicySnapshot', COALESCE(
                    cancellation_extension.cancellation_terms,
                    rate_plan.cancellation_policy_snapshot
                  ),
                  'active', rate_plan.active
                )
                ORDER BY rate_plan.code ASC, rate_plan.name ASC
              ) AS items
       FROM pms.rate_plans rate_plan
       LEFT JOIN pms.flexible_rate_plan_cancellation_extensions cancellation_extension
         ON cancellation_extension.flexible_rate_plan_id = rate_plan.id
        AND cancellation_extension.property_id = rate_plan.property_id
        AND cancellation_extension.room_type_id = rate_plan.room_type_id
        AND cancellation_extension.pricing_contract_version = rate_plan.pricing_contract_version
       WHERE rate_plan.property_id = room_type.property_id
         AND rate_plan.room_type_id = room_type.id
     ) rate_plans ON TRUE
     LEFT JOIN LATERAL (
       SELECT
         MIN(rule.min_stay_nights) FILTER (WHERE rule.min_stay_nights IS NOT NULL)
           AS min_stay_nights,
         MAX(rule.max_stay_nights) FILTER (WHERE rule.max_stay_nights IS NOT NULL)
           AS max_stay_nights,
         BOOL_OR(rule.closed_to_arrival) AS closed_to_arrival,
         BOOL_OR(rule.closed_to_departure) AS closed_to_departure,
         COUNT(*) AS active_rule_count
       FROM pms.rate_rules rule
       WHERE rule.property_id = room_type.property_id
         AND rule.room_type_id = room_type.id
     ) rate_rules ON TRUE
     LEFT JOIN LATERAL (
       SELECT COUNT(*) AS room_count
       FROM pms.rooms room
       WHERE room.property_id = room_type.property_id
         AND room.room_type_id = room_type.id
         AND room.status <> 'retired'
     ) room_counts ON TRUE
     WHERE room_type.property_id = $1
       AND room_type.active
       ${roomTypeFilter}
     ORDER BY room_type.sort_order ASC, room_type.name ASC`,
    params,
  );

  // Published pricing-v2 offers join the legacy plans as "pricing.v2" entries (slice A.2).
  const published = await readPublishedRatePlans(pool, propertyId);
  return {
    items: result.rows.map((row) => {
      const roomType = toPmsRoomType(row);
      return {
        ...roomType,
        ratePlans: [
          ...roomType.ratePlans,
          ...published
            .filter((plan) => plan.roomTypeId === roomType.roomTypeId)
            .map(toPublishedRatePlan),
        ],
      };
    }),
    sourceFreshness: {},
  };
}

function toPublishedRatePlan(plan: PublishedRatePlan): PmsRatePlan {
  return {
    ratePlanId: plan.ratePlanId,
    pricingContractVersion: "pricing.v2",
    code: plan.ratePlanId,
    // Several offers can share a cancellation type; the meal tells them apart in pickers.
    name: `${plan.rateType === "non_refundable" ? "Non-refundable" : "Flexible"}${
      plan.mealPlan && plan.mealPlan !== "room_only"
        ? ` · ${plan.mealPlan.replaceAll("_", " ")}`
        : ""
    }`,
    rateType: plan.rateType,
    mealPlan: plan.mealPlan,
    // Linked offers have no own base; their nightly price comes from the preview.
    baseRate: plan.baseAmount ?? { amountDecimal: "0", currency: plan.currency },
    cancellationPolicySnapshot: toJsonRecord(plan.cancellation),
    active: plan.active,
  };
}

function toPmsRoom(row: TargetPmsRoomRow): PmsRoom {
  return {
    roomId: row.roomId,
    roomTypeId: row.roomTypeId,
    roomNumber: row.roomNumber,
    floor: row.floor,
    status: row.status,
    sortOrder: row.sortOrder,
    metadata: toJsonRecord(row.metadata),
  };
}

function toPmsRoomType(row: TargetPmsRoomTypeRow): PmsRoomType {
  return {
    roomTypeId: row.roomTypeId,
    version: `room-type-facts-v${toInteger(row.roomFactsRevision)}`,
    name: row.name,
    description: row.description,
    category: row.category,
    occupancyLimits: toNumberRecord(row.occupancyLimits),
    attributes: toJsonRecord(row.attributes),
    amenities: toStringArray(row.amenities),
    media: toMediaArray(row.media),
    roomMediaRevision: toInteger(row.roomMediaRevision),
    roomAmenitiesRevision: toInteger(row.roomAmenitiesRevision),
    baseRate: {
      amountDecimal: toDecimalString(row.baseRateAmount),
      currency: row.currency,
    },
    active: row.active,
    sortOrder: row.sortOrder,
    ratePlans: toRatePlans(row.ratePlans),
    rateRulesSummary: {
      minStayNights: row.minStayNights,
      maxStayNights: row.maxStayNights,
      closedToArrival: row.closedToArrival,
      closedToDeparture: row.closedToDeparture,
      activeRuleCount: toInteger(row.activeRuleCount),
    },
    roomCount: toInteger(row.roomCount),
  };
}

function toPmsRoomBlockSummary(row: TargetPmsRoomBlockRow): PmsRoomBlockSummary {
  return {
    blockId: row.blockId,
    version: `room-block-v${row.revision}`,
    roomTypeId: row.roomTypeId,
    roomId: row.roomId,
    startsOn: toDateOnly(row.startsOn),
    endsOn: toDateOnly(row.endsOn),
    blockedCount: toInteger(row.blockedCount),
    reason: row.reason,
    status: row.status,
    kind: row.kind,
    sourceRoomTypeId: row.sourceRoomTypeId,
    sourceRoomTypeName: row.sourceRoomTypeName,
    sourceSummary: row.sourceSummary,
    protected: row.kind !== "manual",
  };
}

function toPmsLinkedInventoryGroup(row: TargetPmsLinkedInventoryGroupRow): PmsLinkedInventoryGroup {
  return {
    groupId: row.groupId,
    name: row.name,
    revision: toInteger(row.revision),
    memberRoomTypeIds: row.memberRoomTypeIds,
  };
}

function toPmsCalendarDay(row: TargetPmsCalendarDayRow): PmsCalendarDay {
  return {
    stayDate: toDateOnly(row.stayDate),
    roomTypeId: row.roomTypeId,
    totalCount: toInteger(row.totalCount),
    assignedCount: toInteger(row.assignedCount),
    occupiedCount: toInteger(row.occupiedCount),
    blockedCount: toInteger(row.blockedCount),
    availableCount: toInteger(row.availableCount),
    status: row.status,
    blocks: toRoomBlockSummaries(row.blocks),
    assignmentRefs: toStringArray(row.assignmentRefs),
    sourceFreshness: toJsonRecord(row.sourceFreshness),
  };
}

function toPmsOperationalReservation(
  row: TargetPmsOperationalReservationRow,
  propertyPlan: PropertyPlanReadModel,
  canReadGuestContact: boolean,
): PmsOperationalReservation {
  const bookedRoomTypeId = row.bookedRoomTypeId.trim();
  const bookedRoomName = row.bookedRoomName.trim();
  const contact = canReadGuestContact
    ? guestContactForPropertyPlan(propertyPlan, row.guestContactAccepted, {
        email: row.primaryGuestEmail,
        phone: row.primaryGuestPhone,
      })
    : { email: HIDDEN_GUEST_CONTACT, phone: HIDDEN_GUEST_CONTACT };

  return {
    guestBookingId: row.guestBookingId,
    bookingReference: row.bookingReference,
    status: row.status,
    source: row.source,
    stay: {
      checkIn: toDateOnly(row.checkIn),
      checkOut: toDateOnly(row.checkOut),
      adults: row.adults,
      children: row.children,
    },
    primaryGuest: {
      displayName: row.primaryGuestDisplayName ?? "",
      email: contact.email,
      phone: contact.phone,
      countryCode: row.primaryGuestCountryCode,
      specialRequests: row.primaryGuestSpecialRequests,
    },
    addOns: toBookingAddOns(row.addOns),
    assignments: toOperationalAssignments(row.assignments),
    checkin: {
      completedAt: toIsoDateTimeOrNull(row.checkinCompletedAt),
      pendingFlags: toStringArray(row.checkinPendingFlags),
    },
    checkout: {
      completedAt: toIsoDateTimeOrNull(row.checkoutCompletedAt),
      pendingFlags: toStringArray(row.checkoutPendingFlags),
    },
    privateNoteCount: toInteger(row.privateNoteCount),
    additionalGuestCount: toInteger(row.additionalGuestCount),
    ...(row.cancellationOutcome
      ? { cancellationOutcome: toCancellationOutcome(row.cancellationOutcome) }
      : {}),
    ...(toCardRefund(row.cardRefund) ? { cardRefund: toCardRefund(row.cardRefund)! } : {}),
    ...(toIsoDateTimeOrNull(row.bookedAt ?? null)
      ? { bookedAt: toIsoDateTimeOrNull(row.bookedAt ?? null)! }
      : {}),
    ...madeByAiChanges(row.madeByAi),
    ...(bookedRoomTypeId && bookedRoomName
      ? { bookedOffer: { roomTypeId: bookedRoomTypeId, roomName: bookedRoomName } }
      : {}),
    ...projectBookingRoomSelection(row.selectedRoomOffer),
    mealDescription: bookedMealDescription(row.selectedRoomOffer),
    roomCount: Math.max(toInteger(row.roomCount), 1),
    pricing: {
      amountStatus: row.amountStatus ?? "recorded",
      totalAmount: {
        amountDecimal: toDecimalString(row.totalAmount),
        currency: row.currency,
      },
      balanceAmount: {
        amountDecimal: toDecimalString(row.balanceAmount),
        currency: row.currency,
      },
    },
    payment: {
      method: row.paymentMethod,
      expectedMethod: row.expectedPaymentMethod,
      status: row.paymentStatus,
      ...paymentBreakdown(row.paymentBreakdown),
    },
    hostResponseDeadlineAt: toIsoDateTimeOrNull(row.hostResponseDeadlineAt),
    ...(row.awaitingHotelPaymentConfirmation === true
      ? { awaitingHotelPaymentConfirmation: true as const }
      : {}),
    ...cardHold(row.cardPayment),
    ...conciergeOfferMark(row.conciergeOffer),
  };
}

/** VAY-2532 D1: the card amount held for the booking, only while the card is authorized. */
function cardHold(value: unknown): Pick<PmsOperationalReservation, "cardHold"> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const { amountDecimal, currency, status } = value as Record<string, unknown>;
  if (status !== "authorized" || typeof currency !== "string") return {};
  if (typeof amountDecimal !== "string" && typeof amountDecimal !== "number") return {};
  return { cardHold: { amountDecimal: toDecimalString(amountDecimal), currency } };
}

const MADE_BY_AI_EVENTS: Readonly<Record<string, PmsMadeByAiChange["change"]>> = {
  "guest_booking.canceled": "cancelled",
  "guest_booking.declined": "declined",
  "guest_booking.host_dates_updated": "dates_changed",
};

/** The AI changes that record their own mark on a booking (aiBookingChangeMark.ts). */
const MADE_BY_AI_ACTIONS: Readonly<Record<string, PmsMadeByAiChange["change"]>> = {
  booking_change_accept: "change_request_approved",
  booking_change_decline: "change_request_declined",
  booking_extras_accept: "extras_accepted",
  booking_extras_decline: "extras_declined",
  booking_mark_paid: "marked_paid",
};

/** VAY-2560: the AI changes a person said Yes to, as their status events record them. */
function madeByAiChanges(value: unknown): Pick<PmsOperationalReservation, "madeByAi"> {
  const changes = toRecordArray(value).flatMap((item): PmsMadeByAiChange[] => {
    const change =
      item.eventType === AI_BOOKING_CHANGE_EVENT
        ? MADE_BY_AI_ACTIONS[String(item.action)]
        : MADE_BY_AI_EVENTS[String(item.eventType)];
    const at = toIsoDateTimeOrNull(typeof item.at === "string" ? item.at : null);
    if (!change || !at) return [];
    const name = typeof item.approvedBy === "string" ? item.approvedBy.trim() : "";
    return [{ change, approvedBy: name || null, at }];
  });
  return changes.length > 0 ? { madeByAi: changes } : {};
}

/** VAY-2545: what booking_metadata.conciergeOffer says, for the hotel. */
function conciergeOfferMark(value: unknown): Pick<PmsOperationalReservation, "conciergeOffer"> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const { channel, perk } = value as Record<string, unknown>;
  if (channel !== "instagram") return {};
  return {
    conciergeOffer: {
      channel,
      perk: typeof perk === "string" && perk.trim() ? perk.trim() : null,
    },
  };
}

function paymentBreakdown(value: unknown): {
  breakdown?: NonNullable<PmsOperationalReservation["payment"]>["breakdown"];
} {
  const breakdown = toJsonRecord(value);
  const money = (key: string): PmsMoney | null => {
    const item = toJsonRecord(breakdown[key]);
    const amountDecimal = typeof item["amountDecimal"] === "string" ? item["amountDecimal"] : "";
    const currency = typeof item["currency"] === "string" ? item["currency"] : "";
    return amountDecimal && currency ? { amountDecimal, currency } : null;
  };
  const grossAmount = money("grossAmount");
  const stripeFee = money("stripeFee");
  const vayadaCommission = money("vayadaCommission");
  const netPayout = money("netPayout");
  return grossAmount && stripeFee && vayadaCommission && netPayout
    ? { breakdown: { grossAmount, stripeFee, vayadaCommission, netPayout } }
    : {};
}

function toRoomBlockSummaries(value: unknown): PmsRoomBlockSummary[] {
  return toRecordArray(value)
    .map((item) => ({
      blockId: String(item.blockId ?? ""),
      version: String(item.version ?? ""),
      roomTypeId: String(item.roomTypeId ?? ""),
      roomId: typeof item.roomId === "string" ? item.roomId : null,
      startsOn: toDateOnly(String(item.startsOn ?? "")),
      endsOn: toDateOnly(String(item.endsOn ?? "")),
      blockedCount: toInteger(Number(item.blockedCount ?? 0)),
      reason: String(item.reason ?? ""),
      status: toRoomBlockStatus(item.status),
      kind: toRoomBlockKind(item.kind),
      sourceRoomTypeId: typeof item.sourceRoomTypeId === "string" ? item.sourceRoomTypeId : null,
      sourceRoomTypeName:
        typeof item.sourceRoomTypeName === "string" ? item.sourceRoomTypeName : null,
      sourceSummary: typeof item.sourceSummary === "string" ? item.sourceSummary : null,
      protected: item.protected === true,
    }))
    .filter(
      (item) => item.blockId.length > 0 && item.version.length > 0 && item.roomTypeId.length > 0,
    );
}

function toRoomBlockKind(value: unknown): PmsRoomBlockKind {
  return value === "linked_booking" || value === "linked_manual_block" ? value : "manual";
}

export type PmsCardRefund = {
  status: "pending" | "succeeded" | "failed";
  amount: string;
  currency: string;
  requestedBy: "guest" | "host";
  failureReason: string | null;
  createdAt: string;
  settledAt: string | null;
  /** What the guest paid by card, refunded or not (two decimals). */
  paidAmount: string | null;
};
function toCardRefund(value: unknown): PmsCardRefund | null {
  const row = value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  if (
    !row ||
    !["pending", "succeeded", "failed"].includes(row["status"] as string) ||
    typeof row["amount"] !== "string" ||
    typeof row["currency"] !== "string" ||
    !["guest", "host"].includes(row["requestedBy"] as string) ||
    typeof row["createdAt"] !== "string"
  )
    return null;
  return {
    status: row["status"] as PmsCardRefund["status"],
    amount: row["amount"],
    currency: row["currency"],
    requestedBy: row["requestedBy"] as PmsCardRefund["requestedBy"],
    failureReason: typeof row["failureReason"] === "string" ? row["failureReason"] : null,
    createdAt: new Date(row["createdAt"]).toISOString(),
    settledAt:
      typeof row["settledAt"] === "string" ? new Date(row["settledAt"]).toISOString() : null,
    paidAmount: typeof row["paidAmount"] === "string" ? row["paidAmount"] : null,
  };
}

function toCancellationOutcome(value: unknown): BookedCancellationOutcome | null {
  const outcome = record(value);
  return outcome &&
    Number.isInteger(outcome.daysBeforeCheckIn) &&
    ["totalMinor", "refundMinor", "retainedMinor"].every(
      (key) => typeof outcome[key] === "string",
    ) &&
    Array.isArray(outcome.rooms)
    ? (outcome as BookedCancellationOutcome)
    : null;
}

function toBookedCancellation(value: unknown): PmsBookedCancellation | null {
  const cancellation = record(value);
  if (cancellation?.kind === "non_refundable") return { kind: "non_refundable" };
  const terms =
    cancellation?.kind === "flexible" ? parseFlexibleCancellationTerms(cancellation.terms) : null;
  return terms ? { kind: "flexible", terms } : null;
}

function toOperationalAssignments(value: unknown): PmsOperationalAssignment[] {
  return toRecordArray(value)
    .map((item) => {
      const stay = record(item.stay);
      // The command compares its row's updated_at as a millisecond ISO string.
      const version = toIsoDateTimeOrNull(
        typeof item.updatedAt === "string" ? item.updatedAt : null,
      );
      return {
        assignmentId: String(item.assignmentId ?? ""),
        roomTypeId: String(item.roomTypeId ?? ""),
        ratePlanId: typeof item.ratePlanId === "string" ? item.ratePlanId : null,
        pricingOfferId: typeof item.pricingOfferId === "string" ? item.pricingOfferId : null,
        bookedCancellation: toBookedCancellation(item.bookedCancellation),
        childAgesAtCheckIn:
          Array.isArray(item.childAgesAtCheckIn) &&
          item.childAgesAtCheckIn.every((age) => Number.isInteger(age))
            ? (item.childAgesAtCheckIn as number[])
            : null,
        roomId: typeof item.roomId === "string" ? item.roomId : null,
        roomNumber: typeof item.roomNumber === "string" ? item.roomNumber : null,
        position: toInteger(Number(item.position ?? 0)),
        assignmentStatus: toAssignmentStatus(item.assignmentStatus),
        channel: String(item.channel ?? "direct"),
        assignedAt: toIsoDateTimeOrNull(
          typeof item.assignedAt === "string" || item.assignedAt instanceof Date
            ? item.assignedAt
            : null,
        ),
        ...(version ? { version } : {}),
        ...(stay
          ? {
              stay: {
                checkIn: toDateOnly(String(stay.checkIn ?? "")),
                checkOut: toDateOnly(String(stay.checkOut ?? "")),
                adults: toInteger(Number(stay.adults ?? 0)),
                children: toInteger(Number(stay.children ?? 0)),
              },
            }
          : {}),
        nightly: toOperationalNights(item.nightly),
      };
    })
    .filter((item) => item.assignmentId.length > 0 && item.roomTypeId.length > 0);
}

function toBookingAddOns(value: unknown): PmsOperationalReservation["addOns"] {
  return toRecordArray(value)
    .map((item) => ({
      selectionId: String(item.selectionId ?? ""),
      addonId: String(item.addonId ?? ""),
      name: String(item.name ?? ""),
      quantity: toInteger(Number(item.quantity ?? 0)),
      serviceDates: Array.isArray(item.serviceDates)
        ? item.serviceDates.filter(
            (date): date is string => typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date),
          )
        : [],
    }))
    .filter(
      (item) =>
        item.selectionId.length > 0 &&
        item.addonId.length > 0 &&
        item.name.length > 0 &&
        item.quantity > 0,
    );
}

function toOperationalNights(value: unknown): PmsOperationalNight[] {
  return toRecordArray(value).map((item) => {
    const applied = record(item.applied);
    return {
      serviceDate: toDateOnly(String(item.serviceDate ?? "")),
      applied: applied
        ? {
            amountDecimal: toDecimalString(String(applied.amountDecimal ?? "0")),
            currency: String(applied.currency ?? ""),
          }
        : null,
      evidenceQuality:
        item.evidenceQuality === "exact" || item.evidenceQuality === "inferred"
          ? item.evidenceQuality
          : "missing",
    };
  });
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function toRecordArray(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is Record<string, unknown> => Boolean(item) && typeof item === "object",
  );
}

function toRoomBlockStatus(value: unknown): PmsRoomBlockStatus {
  return value === "released" || value === "expired" ? value : "active";
}

function toAssignmentStatus(value: unknown): PmsOperationalAssignmentStatus {
  return value === "assigned" ||
    value === "checked_in" ||
    value === "in_house" ||
    value === "checked_out" ||
    value === "canceled" ||
    value === "released"
    ? value
    : "pending";
}

function toRoomBlockWhere(
  propertyId: string,
  range?: { from?: PmsDate; to?: PmsDate },
): { whereSql: string; params: unknown[] } {
  const params: unknown[] = [propertyId];
  const conditions = ["block.property_id = $1"];

  if (range?.from) {
    params.push(range.from);
    conditions.push(`block.ends_on >= $${params.length}::date`);
  }

  if (range?.to) {
    params.push(range.to);
    conditions.push(`block.starts_on <= $${params.length}::date`);
  }

  return { whereSql: conditions.join(" AND "), params };
}

function toReservationWhere(
  propertyId: string,
  filters: PmsReservationListFilters,
  propertyPlan: PropertyPlanReadModel,
): { whereSql: string; params: unknown[] } {
  const params: unknown[] = [propertyId];
  const conditions = ["booking.property_id = $1"];

  if (filters.status) {
    params.push(filters.status);
    conditions.push(`${PMS_OPERATIONAL_RESERVATION_STATUS_SQL} = $${params.length}`);
  }

  if (filters.arrivalFrom) {
    params.push(filters.arrivalFrom);
    conditions.push(`booking.check_in >= $${params.length}::date`);
  }

  if (filters.arrivalTo) {
    params.push(filters.arrivalTo);
    conditions.push(`booking.check_in <= $${params.length}::date`);
  }

  if (filters.search && filters.exactSearch) {
    params.push(filters.search);
    const value = `lower($${params.length})`;
    conditions.push(
      `(lower(booking.public_reference) = ${value}
        OR lower(primary_guest.first_name) = ${value}
        OR lower(primary_guest.last_name) = ${value}
        OR lower(CONCAT(primary_guest.first_name, ' ', primary_guest.last_name)) = ${value}
        OR EXISTS (
          SELECT 1
          FROM pms.operational_booking_assignments assignment_search
          WHERE assignment_search.guest_booking_id = booking.id
            AND assignment_search.property_id = booking.property_id
            AND (
              lower(assignment_search.pms_reservation_ref) = ${value}
              OR lower(assignment_search.external_reservation_id) = ${value}
            )
        ))`,
    );
  } else if (filters.search) {
    params.push(`%${filters.search}%`);
    conditions.push(
      `(booking.public_reference ILIKE $${params.length}
        OR primary_guest.first_name ILIKE $${params.length}
        OR primary_guest.last_name ILIKE $${params.length}
        OR CONCAT(primary_guest.first_name, ' ', primary_guest.last_name) ILIKE $${params.length}
        ${
          (filters.searchGuestContact ?? filters.canReadGuestContact)
            ? `OR (
          (${propertyPlan.limits.guestContactAccess === "always"}
            OR ${BOOKING_HAS_EVER_BEEN_ACCEPTED_SQL})
          AND (
            primary_guest.email ILIKE $${params.length}
            OR primary_guest.phone ILIKE $${params.length}
          )
        )`
            : ""
        }
        OR EXISTS (
          SELECT 1
          FROM pms.operational_booking_assignments assignment_search
          WHERE assignment_search.guest_booking_id = booking.id
            AND assignment_search.property_id = booking.property_id
            AND (
              assignment_search.pms_reservation_ref ILIKE $${params.length}
              OR assignment_search.external_reservation_id ILIKE $${params.length}
            )
        ))`,
    );
  }

  return { whereSql: conditions.join(" AND "), params };
}

function toJsonRecord(value: unknown): PmsJsonRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value)
      .map(([key, raw]) => [key, toJsonValue(raw)] as const)
      .filter((entry): entry is [string, PmsJsonValue] => entry[1] !== undefined),
  );
}

function toJsonValue(value: unknown): PmsJsonValue | undefined {
  if (isJsonScalar(value)) return value;
  if (Array.isArray(value)) {
    return value.map(toJsonValue).filter((item): item is PmsJsonValue => item !== undefined);
  }
  if (value && typeof value === "object") {
    return toJsonRecord(value);
  }
  return undefined;
}

function toNumberRecord(value: unknown): Record<string, number> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value)
      .map(([key, raw]) => [key, Number(raw)] as const)
      .filter(([, raw]) => Number.isFinite(raw)),
  );
}

function toStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function toMediaArray(value: unknown): PmsRoomTypeMedia[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item === "string") return item.length > 0 ? [{ url: item, altText: null }] : [];
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const raw = item as Record<string, unknown>;
    const url = typeof raw.url === "string" ? raw.url : "";
    if (!url) return [];
    const mediaObjectId = typeof raw.mediaObjectId === "string" ? raw.mediaObjectId : undefined;
    const altText =
      typeof raw.altText === "string" ? raw.altText : typeof raw.alt === "string" ? raw.alt : null;
    return [
      {
        ...(mediaObjectId ? { mediaObjectId } : {}),
        url,
        altText,
      },
    ];
  });
}

function toRatePlans(value: unknown): PmsRatePlan[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    .map((item) => ({
      ratePlanId: String(item.ratePlanId ?? ""),
      pricingContractVersion:
        typeof item.pricingContractVersion === "string" ? item.pricingContractVersion : null,
      code: String(item.code ?? ""),
      name: String(item.name ?? ""),
      rateType: toRateType(item.rateType),
      mealPlan: typeof item.mealPlan === "string" ? item.mealPlan : null,
      baseRate: toMoney(item.baseRate),
      cancellationPolicySnapshot: toJsonRecord(item.cancellationPolicySnapshot),
      active: item.active === true,
    }))
    .filter((item) => item.ratePlanId.length > 0);
}

function toRateType(value: unknown): PmsRatePlan["rateType"] {
  return value === "non_refundable" || value === "package" || value === "manual"
    ? value
    : "flexible";
}

function toMoney(value: unknown): PmsMoney {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const raw = value as Record<string, unknown>;
    return {
      amountDecimal: toDecimalString(raw.amountDecimal ?? "0"),
      currency: typeof raw.currency === "string" ? raw.currency : "EUR",
    };
  }
  return { amountDecimal: "0", currency: "EUR" };
}

function isJsonScalar(value: unknown): value is PmsJsonScalar {
  return value === null || ["string", "number", "boolean"].includes(typeof value);
}

function toDecimalString(value: string | number | unknown): string {
  if (typeof value === "number") return value.toFixed(2);
  if (typeof value !== "string") return "0.00";
  const trimmed = value.trim();
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) return "0.00";

  const sign = trimmed.startsWith("-") ? "-" : "";
  const unsigned = trimmed.replace(/^[+-]/, "");
  const [whole, fraction = ""] = unsigned.split(".");
  return `${sign}${whole}.${fraction.padEnd(2, "0").slice(0, 2)}`;
}

function toInteger(value: string | number): number {
  const parsed = typeof value === "number" ? value : Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

function toDateOnly(value: Date | string): string {
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) return "";
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, "0");
    const day = String(value.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  return value.slice(0, 10);
}

function toIsoDateTimeOrNull(value: Date | string | null): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return date.toISOString();
}
